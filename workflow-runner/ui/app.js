// Workflow runner canvas: GitHub Actions-style layout with a gh network debug dock.
import { api, openEvents } from "./api.js";
import { createDebugPanel } from "./debug.js";
import { openDispatchDialog } from "./dispatch.js";
import { copyIcon, copyText, externalIcon, openWorkflowFile } from "./file-viewer.js";
import { between, debounce, formatDuration, h, relativeTime, replace, svg } from "./dom.js";
import { renderLog } from "./logs.js";
import { createSplitter } from "./splitter.js";
import { isActive, statusIcon, statusLabel } from "./status.js";
import { syncTheme } from "./theme.js";

syncTheme();

const POLL_MS = 10_000;
const EVENTS = ["push", "pull_request", "workflow_dispatch", "schedule", "release", "workflow_run", "merge_group", "repository_dispatch"];
const STATUSES = [["", "Any status"], ["in_progress", "In progress"], ["queued", "Queued"], ["success", "Success"], ["failure", "Failure"], ["cancelled", "Cancelled"], ["skipped", "Skipped"]];

const state = {
    repo: null,
    repoInfo: null,
    recentRepos: [],
    workflows: [],
    workflowId: null,
    runId: null,
    filters: { status: "", branch: "", event: "", actor: "" },
    page: 1,
    jobId: null,
    logFilter: "",
};

let pollTimer = null;
let renderToken = 0;

// ---------- Shell ----------

const repoButton = h("wa-button", { appearance: "plain", size: "s", class: "repo-button", "with-caret": true, "on:click": () => openRepoPicker() }, "Select repository");
const refreshButton = h("wa-button", {
    appearance: "plain", size: "s", class: "icon-button", title: "Refresh", "aria-label": "Refresh",
    "on:click": () => refresh("refresh button"),
}, svg("0 0 16 16", [
    { d: "M13.25 8a5.25 5.25 0 1 1-1.54-3.71", fill: "none", stroke: "currentColor", "stroke-width": "1.5", "stroke-linecap": "round" },
    { d: "M13.5 2.25v3h-3", fill: "none", stroke: "currentColor", "stroke-width": "1.5", "stroke-linecap": "round", "stroke-linejoin": "round" },
], { size: 18 }));
const debugBadge = h("span", { class: "debug-badge", hidden: true });
const menuBadge = h("span", { class: "menu-badge", hidden: true, "aria-hidden": "true" });
const debugItem = h("wa-dropdown-item", { type: "checkbox", value: "debug" },
    "Network debug",
    h("span", { slot: "details", class: "muted small" }, "Ctrl/⌘+Shift+D"),
    debugBadge);
const menu = h("wa-dropdown", { class: "app-menu", placement: "bottom-start" },
    h("wa-button", { slot: "trigger", appearance: "plain", size: "s", class: "icon-button", title: "Menu", "aria-label": "Menu" },
        svg("0 0 16 16", [{ d: "M2.5 4h11M2.5 8h11M2.5 12h11", fill: "none", stroke: "currentColor", "stroke-width": "1.5", "stroke-linecap": "round" }], { size: 18 }),
        menuBadge),
    debugItem);
menu.addEventListener("wa-select", (event) => {
    if (event.detail.item === debugItem) debug.toggle();
});

const sidebar = h("nav", { class: "sidebar", "aria-label": "Workflows" });
const main = h("main", { class: "main", tabindex: "-1" });
const toasts = h("div", { class: "toasts", role: "status", "aria-live": "polite" });
const dock = h("section", { class: "debug-dock", hidden: true, "aria-label": "Network debug panel" });
const layout = h("div", { class: "layout" }, sidebar, main);
const splitter = createSplitter(layout);
layout.append(splitter.element);

replace(document.body,
    h("header", { class: "topbar" },
        menu,
        h("span", { class: "topbar-divider", role: "separator", "aria-orientation": "vertical" }),
        h("span", { class: "brand" }, playIcon(), "Actions"),
        repoButton,
        h("span", { class: "spacer" }),
        refreshButton,
    ),
    layout,
    dock,
    toasts,
);

const debug = createDebugPanel(dock);
const syncDebugButton = () => (debugItem.checked = debug.visible);
document.addEventListener("debug-visibility", () => setTimeout(syncDebugButton));
menu.addEventListener("wa-select", () => setTimeout(syncDebugButton));

document.addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === "d") {
        event.preventDefault();
        debug.toggle();
        setTimeout(syncDebugButton);
    }
});

function playIcon() {
    const span = h("span", { class: "brand-icon", "aria-hidden": "true" });
    span.innerHTML = '<svg viewBox="0 0 16 16" width="16" height="16"><path fill="currentColor" d="M8 0a8 8 0 1 1 0 16A8 8 0 0 1 8 0ZM1.5 8a6.5 6.5 0 1 0 13 0 6.5 6.5 0 0 0-13 0Zm4.879-2.773 4.264 2.559a.25.25 0 0 1 0 .428l-4.264 2.559A.25.25 0 0 1 6 10.559V5.442a.25.25 0 0 1 .379-.215Z"/></svg>';
    return span;
}

export function notify(message, variant = "neutral") {
    const item = h("wa-callout", { variant, class: "toast" }, message);
    toasts.append(item);
    setTimeout(() => item.remove(), variant === "danger" ? 8000 : 4500);
}

function errorBlock(error, retry) {
    return h("wa-callout", { variant: "danger", class: "error-block" },
        h("strong", {}, error.githubStatus ? `GitHub returned ${error.githubStatus}. ` : ""),
        error.message,
        retry ? h("div", {}, h("wa-button", { size: "s", appearance: "outlined", "on:click": retry }, "Retry")) : null,
    );
}

function loading(label = "Loading…") {
    return h("div", { class: "loading" }, h("wa-spinner"), label);
}

// ---------- Navigation ----------

function postView() {
    api.post("/api/view", { repo: state.repo, workflowId: state.workflowId, runId: state.runId }).catch(() => {});
}

function schedulePoll(active) {
    clearTimeout(pollTimer);
    pollTimer = null;
    if (active && !document.hidden) pollTimer = setTimeout(() => renderMain("poll", { quiet: true }), POLL_MS);
}

document.addEventListener("visibilitychange", () => {
    if (!document.hidden && !pollTimer) renderMain("visibility", { quiet: true });
});

async function setRepo(repo, initiator = "repo switch") {
    replace(sidebar, loading());
    replace(main);
    try {
        const result = await api.post("/api/repo", { repo }, initiator);
        state.repo = result.repo.fullName;
        state.repoInfo = result.repo;
        state.recentRepos = result.recentRepos;
    } catch (error) {
        replace(sidebar);
        replace(main, errorBlock(error, () => setRepo(repo, initiator)));
        return false;
    }
    replace(repoButton, state.repo);
    state.workflowId = null;
    state.runId = null;
    state.page = 1;
    await loadWorkflows(initiator);
    return true;
}

async function loadWorkflows(initiator) {
    replace(sidebar, loading());
    try {
        const { workflows } = await api.get("/api/workflows", { repo: state.repo }, initiator);
        state.workflows = workflows;
    } catch (error) {
        state.workflows = [];
        replace(sidebar, errorBlock(error, () => loadWorkflows("retry")));
        return;
    }
    renderSidebar();
}

// Active workflows first; disabled ones sink to the bottom, keeping API order otherwise.
function sortWorkflows(workflows) {
    const active = workflows.filter((wf) => wf.state === "active");
    return [...active, ...workflows.filter((wf) => wf.state !== "active")];
}

function renderSidebar() {
    const item = (label, workflowId, extra) => h("button", {
        class: ["nav-item", state.workflowId === workflowId && !state.runId && "active", extra?.disabled && "disabled"],
        title: extra?.title ?? label,
        "on:click": () => showWorkflow(workflowId),
    }, h("span", { class: "nav-label" }, label), extra?.disabled ? h("wa-badge", { variant: "neutral", appearance: "outlined" }, "Disabled") : null);

    replace(sidebar,
        h("div", { class: "sidebar-head" }, h("h2", {}, "Actions")),
        item("All workflows", null),
        h("div", { class: "sidebar-section" }, "Workflows"),
        state.workflows.length
            ? sortWorkflows(state.workflows).map((wf) => item(wf.name, wf.id, { disabled: wf.state !== "active", title: wf.path }))
            : h("p", { class: "muted small" }, "No workflows found."),
    );
}

function showWorkflow(workflowId, initiator = "sidebar") {
    state.workflowId = workflowId;
    state.runId = null;
    state.jobId = null;
    state.page = 1;
    renderSidebar();
    renderMain(initiator);
}

function showRun(runId, initiator = "run link") {
    state.runId = runId;
    state.jobId = null;
    state.logFilter = "";
    renderSidebar();
    renderMain(initiator);
}

function refresh(initiator = "refresh") {
    if (!state.repo) return;
    loadWorkflows(initiator);
    renderMain(initiator);
}

async function renderMain(initiator, { quiet = false } = {}) {
    const token = ++renderToken;
    clearTimeout(pollTimer);
    pollTimer = null;
    postView();
    if (!state.repo) {
        replace(main, h("div", { class: "blank" },
            h("h2", {}, "No repository selected"),
            h("p", { class: "muted" }, "Pick a repository to view its workflows and runs."),
            h("wa-button", { variant: "brand", "on:click": () => openRepoPicker() }, "Select repository")));
        return;
    }
    if (state.runId) return renderRun(token, initiator, quiet);
    return renderRuns(token, initiator, quiet);
}

// ---------- Run list ----------

async function renderRuns(token, initiator, quiet) {
    const workflow = state.workflows.find((wf) => wf.id === state.workflowId) ?? null;
    if (!quiet) replace(main, loading("Loading workflow runs…"));
    let data;
    try {
        data = await api.get("/api/runs", {
            repo: state.repo,
            workflow: state.workflowId,
            status: state.filters.status,
            branch: state.filters.branch,
            event: state.filters.event,
            actor: state.filters.actor,
            page: state.page,
        }, initiator);
    } catch (error) {
        if (token === renderToken) replace(main, errorBlock(error, () => renderMain("retry")));
        return;
    }
    if (token !== renderToken) return;

    const header = h("div", { class: "page-head" },
        h("div", {},
            h("h1", {}, workflow ? workflow.name : "All workflows"),
            workflow ? workflowPathLine(workflow) : null,
        ),
        workflow && workflow.state === "active"
            ? h("wa-button", { size: "s", appearance: "outlined", "with-caret": true, "on:click": () => openDispatchDialog({
                repo: state.repo,
                workflow,
                notify,
                onDispatched: (result) => (result.runId ? showRun(result.runId, "after dispatch") : setTimeout(() => renderMain("after dispatch"), 3000)),
            }) }, "Run workflow")
            : null,
    );

    const box = h("div", { class: "runs-box" },
        h("div", { class: "runs-head" },
            h("strong", {}, `${data.totalCount.toLocaleString()} workflow run${data.totalCount === 1 ? "" : "s"}`),
            h("span", { class: "spacer" }),
            filterControls(),
        ),
        data.runs.length
            ? data.runs.map(runRow)
            : h("div", { class: "blank small" }, hasFilters() ? "No runs match these filters." : "There are no workflow runs yet."),
    );

    const pages = Math.min(Math.ceil(data.totalCount / data.perPage), 400);
    const pager = pages > 1 ? h("div", { class: "pager" },
        h("wa-button", { size: "s", appearance: "outlined", disabled: state.page <= 1, "on:click": () => { state.page -= 1; renderMain("pagination"); } }, "‹ Previous"),
        h("span", { class: "muted small" }, `Page ${state.page} of ${pages}`),
        h("wa-button", { size: "s", appearance: "outlined", disabled: state.page >= pages, "on:click": () => { state.page += 1; renderMain("pagination"); } }, "Next ›"),
    ) : null;

    replace(main, header, box, pager);
    schedulePoll(data.runs.some((run) => isActive(run.status)));
}

function hasFilters() {
    return Object.values(state.filters).some(Boolean);
}

function filterControls() {
    const status = h("wa-select", { size: "s", placeholder: "Status", value: String(STATUSES.findIndex(([v]) => v === state.filters.status)), class: "filter-select" },
        STATUSES.map(([, label], index) => h("wa-option", { value: String(index) }, label)));
    status.addEventListener("change", () => setFilter("status", STATUSES[Number(status.value)]?.[0] ?? ""));

    const events = ["", ...EVENTS];
    const event = h("wa-select", { size: "s", placeholder: "Event", value: String(Math.max(events.indexOf(state.filters.event), 0)), class: "filter-select" },
        events.map((value, index) => h("wa-option", { value: String(index) }, value || "Any event")));
    event.addEventListener("change", () => setFilter("event", events[Number(event.value)] ?? ""));

    const branch = h("wa-input", { size: "s", placeholder: "Branch", value: state.filters.branch, class: "filter-input", "with-clear": true });
    const actor = h("wa-input", { size: "s", placeholder: "Actor", value: state.filters.actor, class: "filter-input", "with-clear": true });
    const onText = (key, el) => debounce(() => setFilter(key, (el.value ?? "").trim()), 500);
    branch.addEventListener("input", onText("branch", branch));
    actor.addEventListener("input", onText("actor", actor));

    return h("div", { class: "filters" }, event, status, branch, actor);
}

function setFilter(key, value) {
    if (state.filters[key] === value) return;
    state.filters[key] = value;
    state.page = 1;
    renderMain("filter");
}

function runRow(run) {
    const duration = between(run.runStartedAt ?? run.createdAt, isActive(run.status) ? null : run.updatedAt);
    return h("div", { class: "run-row" },
        statusIcon(run.status, run.conclusion),
        h("div", { class: "run-main" },
            h("button", { class: "run-title link", "on:click": () => showRun(run.id) }, run.displayTitle || run.name),
            h("div", { class: "muted small" },
                h("strong", {}, run.name), ` #${run.runNumber}: `,
                eventLabel(run.event), run.actor ? ` by ${run.actor}` : "",
                run.runAttempt > 1 ? ` · attempt ${run.runAttempt}` : ""),
        ),
        run.headBranch ? h("span", { class: "branch-tag", title: run.headBranch }, run.headBranch) : h("span"),
        h("div", { class: "run-meta muted small" },
            h("div", { class: "meta-line" }, metaIcon("calendar"), relativeTime(run.createdAt)),
            h("div", { class: "meta-line" }, metaIcon("clock"), duration == null ? "—" : formatDuration(duration)),
        ),
    );
}

const META_ICONS = {
    calendar: "M4.75 0a.75.75 0 0 1 .75.75V2h5V.75a.75.75 0 0 1 1.5 0V2h1.25c.966 0 1.75.784 1.75 1.75v10.5A1.75 1.75 0 0 1 13.25 16H2.75A1.75 1.75 0 0 1 1 14.25V3.75C1 2.784 1.784 2 2.75 2H4V.75A.75.75 0 0 1 4.75 0ZM2.5 7.5v6.75c0 .138.112.25.25.25h10.5a.25.25 0 0 0 .25-.25V7.5Zm10.75-4H2.75a.25.25 0 0 0-.25.25V6h11V3.75a.25.25 0 0 0-.25-.25Z",
    clock: "M8 0a8 8 0 1 1 0 16A8 8 0 0 1 8 0ZM1.5 8a6.5 6.5 0 1 0 13 0 6.5 6.5 0 0 0-13 0Zm7-3.25v2.992l2.028.812a.75.75 0 0 1-.557 1.392l-2.5-1A.751.751 0 0 1 7 8.25v-3.5a.75.75 0 0 1 1.5 0Z",
};

function metaIcon(name) {
    return svg("0 0 16 16", [{ d: META_ICONS[name], fill: "currentColor" }], { size: 14 });
}

function eventLabel(event) {
    const labels = { push: "Commit pushed", pull_request: "Pull request", workflow_dispatch: "Manually run", schedule: "Scheduled" };
    return labels[event] ?? event;
}

function workflowPathLine(workflow) {
    const repoPath = `${state.repo}/${workflow.path}`;
    return h("div", { class: "path-line" },
        h("button", { class: "path-link mono small", type: "button", title: "View workflow file", "on:click": () => openWorkflowFile({ repo: state.repo, workflow, notify }) }, workflow.path),
        h("button", { class: "icon-btn", type: "button", title: `Copy ${repoPath}`, "aria-label": "Copy repository path", "on:click": async () => {
            notify((await copyText(repoPath)) ? `Copied ${repoPath}` : "Copy failed");
        } }, copyIcon()),
        h("a", { class: "icon-btn", href: githubUrl(`blob/HEAD/${workflow.path}`), target: "_blank", rel: "noreferrer", title: "View on GitHub", "aria-label": "View on GitHub" }, externalIcon()),
    );
}

function githubUrl(suffix) {
    return `https://github.com/${state.repo}/${suffix}`;
}

// ---------- Run detail ----------

async function renderRun(token, initiator, quiet) {
    if (!quiet) replace(main, loading("Loading run…"));
    let data;
    try {
        data = await api.get("/api/run", { repo: state.repo, id: state.runId }, initiator);
    } catch (error) {
        if (token === renderToken) replace(main, backLink(), errorBlock(error, () => renderMain("retry")));
        return;
    }
    if (token !== renderToken) return;
    const { run, jobs } = data;
    if (!state.jobId || !jobs.some((job) => job.id === state.jobId)) {
        state.jobId = (jobs.find((job) => job.conclusion === "failure") ?? jobs.find((job) => isActive(job.status)) ?? jobs[0])?.id ?? null;
    }

    const duration = between(run.runStartedAt ?? run.createdAt, isActive(run.status) ? null : run.updatedAt);
    const summary = h("div", { class: "run-summary" },
        summaryCell("Triggered via", eventLabel(run.event), relativeTime(run.createdAt)),
        summaryCell("Status", statusLabel(run.status, run.conclusion)),
        summaryCell("Total duration", duration == null ? "—" : formatDuration(duration)),
        summaryCell("Branch", h("span", { class: "branch-tag" }, run.headBranch ?? "—"), h("span", { class: "mono small muted" }, run.headSha?.slice(0, 7) ?? "")),
        summaryCell("Actor", run.actor ?? "—"),
    );

    const jobList = h("div", { class: "job-list" },
        h("div", { class: "sidebar-section" }, "Jobs"),
        jobs.length ? jobs.map((job) => h("button", {
            class: ["nav-item", job.id === state.jobId && "active"],
            "on:click": () => {
                state.jobId = job.id;
                state.logFilter = "";
                renderMain("job select", { quiet: true });
            },
        }, statusIcon(job.status, job.conclusion, 14), h("span", { class: "nav-label" }, job.name),
        h("span", { class: "muted small" }, formatDuration(between(job.startedAt, job.completedAt)) || ""))) : h("p", { class: "muted small" }, "No jobs yet."),
    );

    const previousLog = main.querySelector(".log-box");
    logScroll = previousLog && currentLog.jobId === state.jobId
        ? { top: previousLog.scrollTop, atBottom: previousLog.scrollHeight - previousLog.scrollTop - previousLog.clientHeight < 40 }
        : null;
    const job = jobs.find((j) => j.id === state.jobId);
    const jobPane = h("section", { class: "job-pane" }, job ? jobView(job) : h("div", { class: "blank" }, "Select a job."));

    replace(main,
        backLink(),
        h("div", { class: "page-head" },
            h("div", { class: "run-heading" },
                statusIcon(run.status, run.conclusion, 24),
                h("div", {},
                    h("h1", {}, run.displayTitle || run.name, h("span", { class: "muted" }, ` #${run.runNumber}`)),
                    h("div", { class: "muted small" }, run.name, run.runAttempt > 1 ? ` · attempt ${run.runAttempt}` : ""),
                ),
            ),
            h("wa-button", { size: "s", appearance: "outlined", href: run.htmlUrl, target: "_blank" }, "Open on GitHub ↗"),
        ),
        summary,
        h("div", { class: "run-body" }, jobList, jobPane),
    );

    if (job) loadJobLog(job, token, initiator);
    schedulePoll(isActive(run.status));
}

function summaryCell(label, ...value) {
    return h("div", { class: "summary-cell" }, h("div", { class: "muted small" }, label), h("div", { class: "summary-value" }, value));
}

function backLink() {
    const workflow = state.workflows.find((wf) => wf.id === state.workflowId);
    return h("button", { class: "back-link link", "on:click": () => showWorkflow(state.workflowId, "back link") }, `← ${workflow ? workflow.name : "All workflows"}`);
}

function jobView(job) {
    const logBox = h("div", { class: "log-box" }, loading("Loading log…"));
    const search = h("wa-input", { size: "s", placeholder: "Search logs", value: state.logFilter, class: "log-search", "with-clear": true });
    search.addEventListener("input", debounce(() => {
        state.logFilter = search.value ?? "";
        paintLog(logBox);
    }, 250));
    return [
        h("div", { class: "job-head" },
            h("div", {},
                h("h2", {}, job.name),
                h("div", { class: "muted small" },
                    statusLabel(job.status, job.conclusion),
                    job.startedAt ? [" · started ", relativeTime(job.startedAt)] : "",
                    job.runnerName ? ` · ${job.runnerName}` : ""),
            ),
            h("span", { class: "spacer" }),
            search,
        ),
        h("ol", { class: "steps" }, job.steps.map((step) => h("li", { class: "step" },
            statusIcon(step.status, step.conclusion, 14),
            h("span", { class: "step-name" }, step.name),
            h("span", { class: "muted small" }, formatDuration(between(step.startedAt, step.completedAt)) || ""),
        ))),
        logBox,
    ];
}

let currentLog = { jobId: null, text: "", truncated: false, message: null };
let logScroll = null;

async function loadJobLog(job, token, initiator) {
    const logBox = main.querySelector(".log-box");
    if (!logBox) return;
    const reuse = currentLog.jobId === job.id && currentLog.text && !isActive(job.status);
    if (!reuse) {
        try {
            const result = await api.get("/api/job-log", { repo: state.repo, job: job.id }, initiator === "poll" ? "poll" : "job log");
            currentLog = { jobId: job.id, text: result.text, truncated: result.truncated, message: result.available ? null : result.message };
        } catch (error) {
            if (token === renderToken) replace(logBox, errorBlock(error));
            return;
        }
    }
    if (token !== renderToken) return;
    paintLog(logBox);
}

function paintLog(logBox) {
    if (currentLog.message) {
        replace(logBox, h("p", { class: "muted small log-message" }, currentLog.message));
        return;
    }
    const restore = logBox.childElementCount && !logBox.querySelector(".loading")
        ? { top: logBox.scrollTop, atBottom: logBox.scrollHeight - logBox.scrollTop - logBox.clientHeight < 40 }
        : logScroll;
    logScroll = null;
    const { fragment, matches } = renderLog(currentLog.text, state.logFilter);
    replace(logBox,
        currentLog.truncated ? h("p", { class: "muted small log-message" }, "Showing the last 2 MB of this log. Open on GitHub for the full log.") : null,
        state.logFilter && !matches ? h("p", { class: "muted small log-message" }, "No matching lines.") : null,
        fragment);
    if (!restore || restore.atBottom) logBox.scrollTop = restore ? logBox.scrollHeight : 0;
    else logBox.scrollTop = restore.top;
}

// ---------- Repository picker ----------

async function openRepoPicker() {
    const input = h("wa-input", { placeholder: "owner/name", label: "Repository", value: state.repo ?? "", autofocus: true });
    const list = h("div", { class: "repo-list" }, loading("Loading your repositories…"));
    const go = h("wa-button", { slot: "footer", variant: "brand" }, "Open");
    const dialog = h("wa-dialog", { label: "Switch repository", "light-dismiss": true },
        input, list,
        h("wa-button", { slot: "footer", appearance: "plain", "data-dialog": "close" }, "Cancel"), go);
    dialog.addEventListener("wa-after-hide", (event) => event.target === dialog && dialog.remove());
    document.body.append(dialog);
    requestAnimationFrame(() => (dialog.open = true));

    const choose = async (repo) => {
        const value = (repo ?? "").trim();
        if (!/^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/.test(value)) {
            notify("Enter a repository as owner/name.", "warning");
            return;
        }
        dialog.open = false;
        if (await setRepo(value)) renderMain("repo switch");
    };
    go.addEventListener("click", () => choose(input.value));
    input.addEventListener("keydown", (event) => event.key === "Enter" && choose(input.value));

    let repos = [];
    const paint = () => {
        const needle = (input.value ?? "").toLowerCase();
        const recent = state.recentRepos.filter((r) => r.toLowerCase().includes(needle));
        const others = repos.filter((r) => !state.recentRepos.includes(r.fullName) && r.fullName.toLowerCase().includes(needle)).slice(0, 50);
        const option = (name, extra) => h("button", { class: "repo-option", "on:click": () => choose(name) }, h("span", {}, name), extra);
        replace(list,
            recent.length ? [h("div", { class: "sidebar-section" }, "Recent"), recent.map((name) => option(name))] : null,
            others.length ? [h("div", { class: "sidebar-section" }, "Your repositories"), others.map((r) => option(r.fullName, r.private ? h("wa-badge", { variant: "neutral", appearance: "outlined" }, "Private") : null))] : null,
            !recent.length && !others.length ? h("p", { class: "muted small" }, "No matches. Press Enter to open the typed repository.") : null,
        );
    };
    input.addEventListener("input", paint);
    try {
        repos = (await api.get("/api/repos", {}, "repo picker")).repos;
    } catch (error) {
        list.prepend(errorBlock(error));
    }
    paint();
}

// ---------- Agent commands & debug stream ----------

openEvents({
    debug: (event) => {
        debug.onEvent(event);
        const pending = debug.pendingCount();
        debugBadge.hidden = menuBadge.hidden = pending === 0;
        debugBadge.textContent = String(pending);
    },
    command: async (command) => {
        if (command.repo && command.repo !== state.repo && !(await setRepo(command.repo, "agent"))) return;
        if (command.name === "refresh") refresh("agent");
        else if (command.name === "show_run") showRun(command.runId, "agent");
        else if (command.name === "show_workflow") showWorkflow(command.workflowId ?? null, "agent");
    },
});

// ---------- Boot ----------

(async function boot() {
    let context;
    try {
        context = await api.get("/api/context", {}, "boot");
    } catch (error) {
        replace(main, errorBlock(error));
        return;
    }
    state.recentRepos = context.recentRepos ?? [];
    splitter.restore(context.layout);
    if (!context.repo) {
        replace(sidebar);
        renderMain("boot");
        openRepoPicker();
        return;
    }
    if (!(await setRepo(context.repo, "boot"))) return;
    state.workflowId = context.workflowId ?? null;
    state.runId = context.runId ?? null;
    renderSidebar();
    renderMain("boot");
})();
