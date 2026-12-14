// Lightweight lint for GitHub Actions workflows: flags common security and reliability risks
// with the source lines they apply to, so the file viewer can list and highlight them.

import { isMap, isScalar, isSeq } from "../vendor/yaml/index.js";

const SEVERITY_ORDER = { danger: 0, warning: 1, info: 2 };
const DEPLOY_PATTERN = /deploy|release|publish/i;
const SHA_PATTERN = /^[0-9a-f]{40}$/i;
const VERSION_PATTERN = /^v?\d+(\.\d+)*$/;
const EXPRESSION_PATTERN = /\$\{\{\s*([^}]*?)\s*\}\}/g;
const UNTRUSTED_PATTERN = /\b(github\.event\.[\w.[\]'"*-]+|github\.head_ref)\b/;
const SAFE_EVENT_PATTERN = /^github\.event\.(inputs\.|.*\.(number|id|sha)$)/;

/**
 * @typedef {{ severity: "danger"|"warning"|"info", label: string, detail: string|null, message: string, line: number, endLine: number }} WorkflowRisk
 * @param {import("../vendor/yaml/index.js").Document} doc parsed workflow
 * @param {{ lineAt: (offset: number) => number, filePath?: string|null }} context
 * @returns {WorkflowRisk[]}
 */
export function findWorkflowRisks(doc, { lineAt, filePath = null }) {
    const root = doc.contents;
    if (!isMap(root)) return [];

    const pairs = (node) => (isMap(node) ? node.items.filter((pair) => pair.key != null) : []);
    const keyOf = (pair) => (isScalar(pair.key) ? String(pair.key.value) : String(pair.key ?? ""));
    const pairFor = (node, key) => pairs(node).find((pair) => keyOf(pair) === key);
    const get = (node, key) => pairFor(node, key)?.value;
    const text = (node) => (isScalar(node) && node.value != null ? String(node.value) : null);
    const span = (node) => {
        if (!node?.range) return { line: 1, endLine: 1 };
        const line = lineAt(node.range[0]);
        return { line, endLine: Math.max(line, lineAt(Math.max(node.range[0], node.range[1] - 1))) };
    };
    const pairSpan = (pair) => {
        const key = span(pair.key);
        return pair.value?.range ? { line: key.line, endLine: Math.max(key.endLine, span(pair.value).endLine) } : key;
    };

    const risks = [];
    const add = (severity, label, detail, message, where) => risks.push({ severity, label, detail, message, ...where });
    const headSpan = () => {
        const name = pairFor(root, "name") ?? root.items[0];
        return name ? pairSpan(name) : { line: 1, endLine: 1 };
    };

    const onPair = pairFor(root, "on");
    const triggers = triggerMap(onPair?.value);
    const jobs = pairs(get(root, "jobs"));

    if (!pairFor(root, "permissions") && !(jobs.length && jobs.every((job) => pairFor(job.value, "permissions")))) {
        add("warning", "Default token permissions", "default token scope",
            "Jobs without a permissions block get the repository's default GITHUB_TOKEN scope. Add `permissions:` with the least access needed.",
            headSpan());
    }

    const deploys = DEPLOY_PATTERN.test(`${filePath ?? ""} ${text(get(root, "name")) ?? ""} ${text(get(root, "run-name")) ?? ""}`)
        || jobs.some((job) => DEPLOY_PATTERN.test(`${keyOf(job)} ${text(get(job.value, "name")) ?? ""}`) || pairFor(job.value, "environment"));
    if (deploys && !pairFor(root, "concurrency") && !jobs.every((job) => pairFor(job.value, "concurrency"))) {
        add("warning", "Deploys can overlap", "runs can overlap",
            "This workflow deploys but has no `concurrency:` group, so two runs can deploy over each other.",
            headSpan());
    }

    const target = triggers.get("pull_request_target");
    if (target) {
        add("warning", "Runs fork PRs with secrets", "pull_request_target",
            "pull_request_target runs in the base repository's context with secrets and a write token. Never check out or run code from the PR head.",
            target.where);
    }

    const dispatch = triggers.get("workflow_dispatch");
    if (dispatch && !pairs(get(dispatch.config, "inputs")).length) {
        add("info", "Manual run takes no inputs", "workflow_dispatch",
            "workflow_dispatch defines no inputs, so manual runs can't be parameterised.",
            dispatch.where);
    }

    for (const job of jobs) {
        const jobId = keyOf(job);
        const secrets = pairFor(job.value, "secrets");
        if (text(secrets?.value) === "inherit") {
            add("warning", "Shares all secrets", jobId,
                `Job "${jobId}" passes every repository secret to the called workflow. Pass only the secrets it needs.`,
                pairSpan(secrets));
        }
        checkUses(pairFor(job.value, "uses"), jobId);
        const steps = get(job.value, "steps");
        for (const step of isSeq(steps) ? steps.items : []) {
            checkUses(pairFor(step, "uses"), jobId);
            const run = pairFor(step, "run");
            const script = text(run?.value);
            if (!script) continue;
            const injected = [...script.matchAll(EXPRESSION_PATTERN)]
                .map((match) => match[1].match(UNTRUSTED_PATTERN)?.[1])
                .find((expr) => expr && !SAFE_EVENT_PATTERN.test(expr));
            if (injected) {
                add("danger", "Untrusted input in script", injected,
                    `\`\${{ ${injected} }}\` is expanded directly into a shell script. Pass it through \`env:\` and reference the variable instead.`,
                    pairSpan(run));
            }
        }
    }

    function checkUses(pair, jobId) {
        const ref = text(pair?.value);
        if (!ref || ref.startsWith("./") || ref.startsWith("docker://")) return;
        const at = ref.lastIndexOf("@");
        const version = at === -1 ? "" : ref.slice(at + 1);
        if (SHA_PATTERN.test(version) || VERSION_PATTERN.test(version)) return;
        add("warning", "Action not pinned", ref,
            `${ref} (job "${jobId}") tracks ${version ? `the moving ref "${version}"` : "the default branch"}. Pin to a release tag or commit SHA.`,
            pairSpan(pair));
    }

    function triggerMap(node) {
        const map = new Map();
        if (isScalar(node)) map.set(String(node.value), { config: null, where: span(node) });
        else if (isSeq(node)) node.items.forEach((entry) => isScalar(entry) && map.set(String(entry.value), { config: null, where: span(entry) }));
        else for (const pair of pairs(node)) map.set(keyOf(pair), { config: pair.value, where: pairSpan(pair) });
        return map;
    }

    return risks.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || a.line - b.line);
}
