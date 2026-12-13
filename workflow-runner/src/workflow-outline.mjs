// Build a document outline (like an editor's symbol tree) for a GitHub Actions workflow file.
// Every item carries 1-based source lines so the UI can jump to and highlight its block.

import { LineCounter, isAlias, isMap, isScalar, isSeq, parseDocument } from "../vendor/yaml/index.js";

const MAX_DETAIL = 60;
const SECTION_KINDS = {
    name: "name",
    "run-name": "name",
    on: "triggers",
    permissions: "permissions",
    env: "env",
    defaults: "defaults",
    concurrency: "concurrency",
    jobs: "jobs",
};
const FILTER_KEYS = new Set(["branches", "branches-ignore", "tags", "tags-ignore", "paths", "paths-ignore", "types", "workflows"]);

/**
 * @typedef {{ label: string, detail: string|null, kind: string, line: number, endLine: number, children: OutlineItem[] }} OutlineItem
 * @param {string} source workflow YAML
 * @returns {{ outline: OutlineItem[], errors: Array<{ message: string, line: number|null }>, lineCount: number }}
 */
export function buildWorkflowOutline(source) {
    const text = String(source ?? "");
    const lineCounter = new LineCounter();
    const doc = parseDocument(text, { lineCounter, maxAliasCount: 50, uniqueKeys: false, prettyErrors: false });
    const lineCount = text === "" ? 0 : text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
    const errors = doc.errors.map((error) => ({
        message: String(error.message).split("\n")[0],
        line: Array.isArray(error.pos) ? lineCounter.linePos(error.pos[0]).line : null,
    }));

    const lineAt = (offset) => lineCounter.linePos(Math.max(0, offset)).line;
    const startLine = (node) => (node?.range ? lineAt(node.range[0]) : null);
    const endLine = (node, fallback) => (node?.range ? lineAt(Math.max(node.range[0], node.range[1] - 1)) : fallback);

    function item(label, kind, keyNode, valueNode, { detail = null, children = [] } = {}) {
        const line = startLine(keyNode) ?? startLine(valueNode) ?? 1;
        return { label, detail, kind, line, endLine: Math.max(line, endLine(valueNode, line), endLine(keyNode, line)), children };
    }

    const pairs = (node) => (isMap(node) ? node.items.filter((pair) => pair.key != null) : []);
    const get = (node, key) => pairs(node).find((pair) => keyText(pair.key) === key)?.value;

    function generic(pair, kind, depth) {
        const children = depth > 0 && isMap(pair.value)
            ? pairs(pair.value).map((child) => generic(child, kind, depth - 1))
            : [];
        return item(keyText(pair.key), kind, pair.key, pair.value, { detail: summarize(pair.value), children });
    }

    function triggers(pair) {
        const value = pair.value;
        let children = [];
        if (isScalar(value)) {
            children = [item(String(value.value), "trigger", value, value)];
        } else if (isSeq(value)) {
            children = value.items.map((entry) => item(summarize(entry) ?? "trigger", "trigger", entry, entry));
        } else if (isMap(value)) {
            children = pairs(value).map((trigger) => {
                const name = keyText(trigger.key);
                const config = trigger.value;
                const nested = [];
                if (name === "schedule" && isSeq(config)) {
                    for (const entry of config.items) {
                        const cron = get(entry, "cron");
                        nested.push(item(`cron: ${summarize(cron) ?? "?"}`, "schedule", entry, entry));
                    }
                }
                for (const child of pairs(config)) {
                    const key = keyText(child.key);
                    if (["inputs", "outputs", "secrets"].includes(key)) {
                        nested.push(item(key, "group", child.key, child.value, {
                            children: pairs(child.value).map((input) => item(keyText(input.key), "input", input.key, input.value, {
                                detail: summarize(get(input.value, "type")) ?? summarize(get(input.value, "description")),
                            })),
                        }));
                    } else {
                        nested.push(item(key, FILTER_KEYS.has(key) ? "filter" : "key", child.key, child.value, { detail: summarize(child.value) }));
                    }
                }
                return item(name, "trigger", trigger.key, config, { children: nested });
            });
        }
        return item("on", "triggers", pair.key, value, { detail: isScalar(value) ? summarize(value) : null, children });
    }

    function steps(pair) {
        const list = isSeq(pair.value) ? pair.value.items : [];
        return item("steps", "group", pair.key, pair.value, {
            detail: `${list.length}`,
            children: list.map((step, index) => {
                const name = summarize(get(step, "name"));
                const uses = summarize(get(step, "uses"));
                const run = get(step, "run");
                const runLine = isScalar(run) ? firstLine(run.value) : null;
                const label = name ?? (uses ? `Run ${uses}` : runLine ? `Run ${runLine}` : `Step ${index + 1}`);
                const detail = name ? (uses ?? (get(step, "id") ? `#${summarize(get(step, "id"))}` : null)) : null;
                return item(label, "step", step, step, { detail });
            }),
        });
    }

    function jobs(pair) {
        const children = pairs(pair.value).map((job) => {
            const id = keyText(job.key);
            const name = summarize(get(job.value, "name"));
            const nested = pairs(job.value)
                .filter((child) => keyText(child.key) !== "name")
                .map((child) => (keyText(child.key) === "steps" ? steps(child) : generic(child, "key", 1)));
            return item(name ?? id, "job", job.key, job.value, { detail: name && name !== id ? id : null, children: nested });
        });
        return item("jobs", "jobs", pair.key, pair.value, { detail: `${children.length}`, children });
    }

    const outline = pairs(doc.contents).map((pair) => {
        const key = keyText(pair.key);
        if (key === "on") return triggers(pair);
        if (key === "jobs") return jobs(pair);
        return generic(pair, SECTION_KINDS[key] ?? "key", key === "permissions" || key === "env" || key === "defaults" || key === "concurrency" ? 2 : 0);
    });

    return { outline, errors, lineCount };
}

function keyText(key) {
    if (isScalar(key)) return String(key.value);
    return String(key ?? "");
}

function firstLine(value) {
    const line = String(value ?? "").split("\n").map((part) => part.trim()).find(Boolean);
    return line ? truncate(line) : null;
}

function truncate(text) {
    return text.length > MAX_DETAIL ? `${text.slice(0, MAX_DETAIL - 1)}…` : text;
}

/** Short one-line description of a value: scalars verbatim, scalar lists comma-joined, otherwise null. */
function summarize(node) {
    if (node == null) return null;
    if (isAlias(node)) return `*${node.source}`;
    if (isScalar(node)) return node.value === null ? null : firstLine(node.value);
    if (isSeq(node) && node.items.every((entry) => isScalar(entry))) {
        return truncate(node.items.map((entry) => String(entry.value)).join(", "));
    }
    return null;
}
