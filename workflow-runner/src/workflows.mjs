// GitHub Actions operations used by the canvas. All user-provided values are validated
// here before they are placed into a REST path or query string.

import { ghApi, GhError } from "./github.mjs";
import { parseDispatchInputs, parseTriggers } from "./workflow-inputs.mjs";
import { buildWorkflowOutline } from "./workflow-outline.mjs";

const RUN_STATUSES = new Set([
    "completed", "action_required", "cancelled", "failure", "neutral", "skipped", "stale", "success",
    "timed_out", "in_progress", "queued", "requested", "waiting", "pending",
]);
const MAX_LOG_BYTES = 2 * 1024 * 1024;
const RUNS_PER_PAGE = 25;

export class ValidationError extends Error {
    constructor(message) {
        super(message);
        this.status = 400;
    }
}

export function validateRepo(repo) {
    if (typeof repo !== "string" || !/^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/.test(repo) || repo.includes("..")) {
        throw new ValidationError("Repository must look like owner/name.");
    }
    const [owner, name] = repo.split("/");
    return `${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
}

function validateId(value, label) {
    const text = String(value ?? "");
    if (!/^\d{1,20}$/.test(text)) throw new ValidationError(`${label} must be numeric.`);
    return text;
}

export function validateRef(ref, label = "Branch") {
    if (
        typeof ref !== "string" || ref.length < 1 || ref.length > 255 || ref.startsWith("-") ||
        ref.includes("..") || /[\x00-\x20\x7f~^:?*[\\]/.test(ref)
    ) {
        throw new ValidationError(`${label} is not a valid git ref.`);
    }
    return ref;
}

function query(params) {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
        if (value !== undefined && value !== null && value !== "") search.set(key, String(value));
    }
    const text = search.toString();
    return text ? `?${text}` : "";
}

export async function listRepos({ initiator } = {}) {
    const repos = await ghApi(
        `user/repos${query({ per_page: 100, sort: "pushed", affiliation: "owner,collaborator,organization_member" })}`,
        { initiator },
    );
    return (repos ?? []).map((repo) => ({ fullName: repo.full_name, private: repo.private, pushedAt: repo.pushed_at }));
}

export async function getRepo(repo, { initiator } = {}) {
    const path = validateRepo(repo);
    const data = await ghApi(`repos/${path}`, { initiator });
    return {
        fullName: data.full_name,
        defaultBranch: data.default_branch,
        private: data.private,
        htmlUrl: data.html_url,
        canPush: Boolean(data.permissions?.push),
    };
}

export async function listWorkflows(repo, { initiator } = {}) {
    const path = validateRepo(repo);
    const data = await ghApi(`repos/${path}/actions/workflows${query({ per_page: 100 })}`, { initiator });
    return (data?.workflows ?? [])
        .map((workflow) => ({
            id: workflow.id,
            name: workflow.name,
            path: workflow.path,
            state: workflow.state,
            htmlUrl: workflow.html_url,
        }))
        .sort((a, b) => a.name.localeCompare(b.name));
}

function mapRun(run) {
    return {
        id: run.id,
        name: run.name,
        displayTitle: run.display_title,
        runNumber: run.run_number,
        runAttempt: run.run_attempt,
        event: run.event,
        status: run.status,
        conclusion: run.conclusion,
        workflowId: run.workflow_id,
        headBranch: run.head_branch,
        headSha: run.head_sha,
        actor: run.triggering_actor?.login ?? run.actor?.login ?? null,
        actorAvatar: run.triggering_actor?.avatar_url ?? run.actor?.avatar_url ?? null,
        createdAt: run.created_at,
        updatedAt: run.updated_at,
        runStartedAt: run.run_started_at,
        htmlUrl: run.html_url,
        path: run.path,
    };
}

export async function listRuns(repo, filters = {}, { initiator } = {}) {
    const path = validateRepo(repo);
    const params = { per_page: RUNS_PER_PAGE, page: 1 };
    if (filters.page !== undefined && filters.page !== "") {
        const page = Number(validateId(filters.page, "Page"));
        params.page = Math.min(Math.max(page, 1), 400);
    }
    if (filters.status) {
        if (!RUN_STATUSES.has(filters.status)) throw new ValidationError("Unknown run status filter.");
        params.status = filters.status;
    }
    if (filters.branch) params.branch = validateRef(filters.branch);
    if (filters.event) {
        if (!/^[a-z_]{1,40}$/.test(filters.event)) throw new ValidationError("Unknown event filter.");
        params.event = filters.event;
    }
    if (filters.actor) {
        if (!/^[A-Za-z0-9-]{1,39}(\[bot\])?$/.test(filters.actor)) throw new ValidationError("Invalid actor filter.");
        params.actor = filters.actor;
    }
    const base = filters.workflowId
        ? `repos/${path}/actions/workflows/${validateId(filters.workflowId, "Workflow")}/runs`
        : `repos/${path}/actions/runs`;
    const data = await ghApi(`${base}${query(params)}`, { initiator });
    return {
        totalCount: data?.total_count ?? 0,
        page: params.page,
        perPage: RUNS_PER_PAGE,
        runs: (data?.workflow_runs ?? []).map(mapRun),
    };
}

function mapJob(job) {
    return {
        id: job.id,
        name: job.name,
        status: job.status,
        conclusion: job.conclusion,
        startedAt: job.started_at,
        completedAt: job.completed_at,
        htmlUrl: job.html_url,
        runnerName: job.runner_name,
        labels: job.labels ?? [],
        steps: (job.steps ?? []).map((step) => ({
            number: step.number,
            name: step.name,
            status: step.status,
            conclusion: step.conclusion,
            startedAt: step.started_at,
            completedAt: step.completed_at,
        })),
    };
}

export async function getRun(repo, runId, { initiator } = {}) {
    const path = validateRepo(repo);
    const id = validateId(runId, "Run");
    const [run, jobs] = await Promise.all([
        ghApi(`repos/${path}/actions/runs/${id}`, { initiator }),
        ghApi(`repos/${path}/actions/runs/${id}/jobs${query({ per_page: 100, filter: "latest" })}`, { initiator }),
    ]);
    return { run: mapRun(run), jobs: (jobs?.jobs ?? []).map(mapJob) };
}

export async function getJobLog(repo, jobId, { initiator } = {}) {
    const path = validateRepo(repo);
    const id = validateId(jobId, "Job");
    let text;
    try {
        text = await ghApi(`repos/${path}/actions/jobs/${id}/logs`, { raw: true, initiator, timeoutMs: 60_000 });
    } catch (error) {
        if (error instanceof GhError && (error.status === 404 || error.status === 410)) {
            return { available: false, truncated: false, text: "", message: "Logs are not available for this job yet, or have expired." };
        }
        throw error;
    }
    const buffer = Buffer.from(text, "utf8");
    if (buffer.length <= MAX_LOG_BYTES) return { available: true, truncated: false, text };
    const tail = buffer.subarray(buffer.length - MAX_LOG_BYTES).toString("utf8");
    return { available: true, truncated: true, text: tail.slice(tail.indexOf("\n") + 1) };
}

/** Validate a repository workflow file path and return it URL-encoded per segment. */
function workflowFilePath(filePath, action) {
    if (!/^\.github\/workflows\/[\w./-]+\.ya?ml$/.test(filePath) || filePath.includes("..")) {
        throw new ValidationError(`This workflow is not defined by a repository workflow file and ${action}.`);
    }
    return filePath.split("/").map(encodeURIComponent).join("/");
}

// GitHub-managed (dynamic/) workflows have no YAML of their own, but some are
// driven by a configuration file in the repository.
const MANAGED_CONFIG_FILES = [
    [/^dynamic\/dependabot\//, [".github/dependabot.yml", ".github/dependabot.yaml"]],
    [/^dynamic\/copilot-swe-agent\//, [".github/workflows/copilot-setup-steps.yml", ".github/workflows/copilot-setup-steps.yaml"]],
];

export function managedConfigCandidates(workflowPath) {
    const match = MANAGED_CONFIG_FILES.find(([pattern]) => pattern.test(String(workflowPath ?? "")));
    return match ? [...match[1]] : [];
}

async function fetchFile(repoPath, filePath, ref, initiator) {
    const encoded = filePath.split("/").map(encodeURIComponent).join("/");
    try {
        return await ghApi(`repos/${repoPath}/contents/${encoded}${query({ ref })}`, { initiator });
    } catch (error) {
        if (error instanceof GhError && error.status === 404) return null;
        throw error;
    }
}

async function resolveWorkflowSource(repoPath, workflow, ref, initiator) {
    const workflowPath = String(workflow.path ?? "");
    const candidates = managedConfigCandidates(workflowPath);
    if (!candidates.length) {
        const filePath = workflowPath;
        workflowFilePath(filePath, "has no file to show");
        return { filePath, managed: false, content: await fetchFile(repoPath, filePath, ref, initiator) };
    }
    for (const filePath of candidates) {
        const content = await fetchFile(repoPath, filePath, ref, initiator);
        if (content) return { filePath, managed: true, content };
    }
    return { filePath: null, managed: true, content: null };
}

const TRIGGERS_QUERY = `query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    object(expression: "HEAD:.github/workflows") {
      ... on Tree { entries { path object { ... on Blob { text } } } }
    }
  }
}`;

// Reads every workflow file in one GraphQL call and returns { [path]: events[] }.
export async function getWorkflowTriggers(repo, { initiator } = {}) {
    const path = validateRepo(repo);
    const [owner, name] = path.split("/");
    const data = await ghApi("graphql", { method: "POST", body: { query: TRIGGERS_QUERY, variables: { owner, name } }, initiator });
    const triggers = {};
    for (const entry of data?.data?.repository?.object?.entries ?? []) {
        if (/\.ya?ml$/.test(entry.path) && typeof entry.object?.text === "string") {
            triggers[entry.path] = parseTriggers(entry.object.text);
        }
    }
    return { triggers };
}

export async function getWorkflowConfig(repo, workflowId, { initiator } = {}) {
    const path = validateRepo(repo);
    const id = validateId(workflowId, "Workflow");
    const workflow = await ghApi(`repos/${path}/actions/workflows/${id}`, { initiator });
    const workflowPath = String(workflow.path ?? "");
    if (!managedConfigCandidates(workflowPath).length) return { path: null, htmlUrl: null };
    const { filePath, content } = await resolveWorkflowSource(path, workflow, undefined, initiator);
    return { path: filePath, htmlUrl: content?.html_url ?? null };
}

export async function getWorkflowFile(repo, workflowId, ref, { initiator } = {}) {
    const path = validateRepo(repo);
    const id = validateId(workflowId, "Workflow");
    const selectedRef = ref ? validateRef(ref) : undefined;
    const workflow = await ghApi(`repos/${path}/actions/workflows/${id}`, { initiator });
    const { filePath, managed, content } = await resolveWorkflowSource(path, workflow, selectedRef, initiator);
    if (!content) {
        throw new ValidationError(managed
            ? "This GitHub-managed workflow has no configuration file in this repository."
            : "The workflow file was not found.");
    }
    if (content.type !== "file" || content.encoding !== "base64") {
        throw new ValidationError("The workflow file is too large or not a regular file.");
    }
    const source = Buffer.from(String(content.content ?? ""), "base64").toString("utf8");
    return {
        workflow: { id: workflow.id, name: workflow.name, path: String(workflow.path ?? ""), state: workflow.state },
        filePath,
        managed,
        ref: selectedRef ?? null,
        sha: content.sha,
        size: content.size,
        htmlUrl: content.html_url,
        source,
        ...buildWorkflowOutline(source, { filePath, risks: !/(^|\/)dependabot\.ya?ml$/.test(filePath) }),
    };
}

export async function getDispatchForm(repo, workflowId, ref, { initiator } = {}) {
    const path = validateRepo(repo);
    const id = validateId(workflowId, "Workflow");
    const [workflow, repoInfo, branches] = await Promise.all([
        ghApi(`repos/${path}/actions/workflows/${id}`, { initiator }),
        ghApi(`repos/${path}`, { initiator }),
        ghApi(`repos/${path}/branches${query({ per_page: 100 })}`, { initiator }),
    ]);
    const selectedRef = ref ? validateRef(ref) : repoInfo.default_branch;
    const filePath = String(workflow.path ?? "");
    const encodedFilePath = workflowFilePath(filePath, "can't be dispatched here");

    let definition = { dispatchable: false, inputs: [] };
    let message = null;
    try {
        const content = await ghApi(`repos/${path}/contents/${encodedFilePath}${query({ ref: selectedRef })}`, { initiator });
        const source = Buffer.from(String(content?.content ?? ""), "base64").toString("utf8");
        definition = parseDispatchInputs(source);
        if (!definition.dispatchable) message = `This workflow has no workflow_dispatch trigger on ${selectedRef}.`;
    } catch (error) {
        if (error instanceof GhError && error.status === 404) {
            message = `The workflow file does not exist on ${selectedRef}.`;
        } else {
            throw error;
        }
    }

    const branchNames = (branches ?? []).map((branch) => branch.name);
    if (!branchNames.includes(repoInfo.default_branch)) branchNames.unshift(repoInfo.default_branch);
    return {
        workflow: { id: workflow.id, name: workflow.name, path: filePath, state: workflow.state },
        defaultBranch: repoInfo.default_branch,
        ref: selectedRef,
        branches: branchNames,
        canPush: Boolean(repoInfo.permissions?.push),
        dispatchable: definition.dispatchable && workflow.state === "active",
        inputs: definition.inputs,
        message: workflow.state !== "active" ? "This workflow is disabled." : message,
    };
}

export async function dispatchWorkflow(repo, workflowId, ref, inputs, { initiator } = {}) {
    const path = validateRepo(repo);
    const id = validateId(workflowId, "Workflow");
    validateRef(ref);
    if (inputs !== undefined && (typeof inputs !== "object" || inputs === null || Array.isArray(inputs))) {
        throw new ValidationError("Inputs must be an object.");
    }
    const entries = Object.entries(inputs ?? {});
    if (entries.length > 25) throw new ValidationError("GitHub accepts at most 25 workflow inputs.");
    const normalized = {};
    for (const [key, value] of entries) {
        if (!/^[A-Za-z_][A-Za-z0-9_-]{0,99}$/.test(key)) throw new ValidationError(`Invalid input name: ${key}`);
        const text = typeof value === "boolean" ? String(value) : String(value ?? "");
        if (text.length > 65_535) throw new ValidationError(`Input ${key} is too long.`);
        normalized[key] = text;
    }
    const result = await ghApi(`repos/${path}/actions/workflows/${id}/dispatches`, {
        method: "POST",
        body: { ref, inputs: normalized },
        initiator,
    });
    return {
        submitted: true,
        runId: result?.workflow_run_id ?? null,
        htmlUrl: result?.html_url ?? null,
    };
}
