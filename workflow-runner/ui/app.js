// Workflow runner canvas: GitHub Actions-style layout with a gh network debug dock.
import { api, openEvents } from "./api.js";
import { createDebugPanel } from "./debug.js";
import { openDispatchDialog } from "./dispatch.js";
import { copyIcon, copyText, externalIcon, openWorkflowFile, shortPath } from "./file-viewer.js";
import { between, debounce, formatDuration, h, relativeTime, replace, svg } from "./dom.js";
import { renderLog } from "./logs.js";
import { createRepoPicker } from "./repo-picker.js";
import { createSplitter } from "./splitter.js";
import { isActive, statusIcon, statusLabel } from "./status.js";
import { syncTheme } from "./theme.js";
import { groupWorkflows, isManagedWorkflow } from "./workflow-groups.js";

syncTheme();

const POLL_MS = 10_000;
const EVENTS = ["push", "pull_request", "workflow_dispatch", "schedule", "release", "workflow_run", "merge_group", "repository_dispatch"];
const STATUSES = [["", "Any status"], ["in_progress", "In progress"], ["queued", "Queued"], ["success", "Success"], ["failure", "Failure"], ["cancelled", "Cancelled"], ["skipped", "Skipped"]];

const state = {
    repo: null,
    repoInfo: null,
    recentRepos: [],
    workflows: [],
    triggers: {},
    triggerFilter: "",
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

const repoPicker = createRepoPicker({
    onChoose: async (repo) => (await setRepo(repo)) && renderMain("repo switch"),
    getRecent: () => state.recentRepos,
    notify: (message, variant) => notify(message, variant),
});
const refreshButton = h("wa-button", {
    appearance: "plain", size: "s", class: "icon-button", title: "Refresh", "aria-label": "Refresh",
    "on:click": () => refresh("refresh button"),
}, svg("0 0 16 16", [
    { d: "M13.25 8a5.25 5.25 0 1 1-1.54-3.71", fill: "none", stroke: "currentColor", "stroke-width": "1.5", "stroke-linecap": "round" },
    { d: "M13.5 2.25v3h-3", fill: "none", stroke: "currentColor", "stroke-width": "1.5", "stroke-linecap": "round", "stroke-linejoin": "round" },
], { size: 18 }));
const debugBadge = h("span", { class: "menu-badge", hidden: true, "aria-hidden": "true" });
const debugButton = h("wa-button", {
    appearance: "plain", size: "s", class: "icon-button debug-button", title: "Network debug (Ctrl/⌘+Shift+D)", "aria-label": "Network debug",
    "aria-pressed": "false", "on:click": () => { debug.toggle(); syncDebugButton(); },
}, svg("0 0 16 16", [
    { d: "M4.72.22a.75.75 0 0 1 1.06 0l1 .999a3.488 3.488 0 0 1 2.441 0l.999-1a.748.748 0 0 1 1.265.332.75.75 0 0 1-.205.729l-.775.776c.616.63.995 1.493.995 2.444v.327c0 .1-.009.197-.025.292.408.14.764.392 1.029.722l1.968-.787a.75.75 0 0 1 .556 1.392L13 7.258V9h2.25a.75.75 0 0 1 0 1.5H13v.5c0 .409-.049.806-.141 1.186l2.17.868a.75.75 0 0 1-.557 1.392l-2.184-.873A4.997 4.997 0 0 1 8 16a4.997 4.997 0 0 1-4.288-2.427l-2.183.873a.75.75 0 0 1-.558-1.392l2.17-.868A5.036 5.036 0 0 1 3 11v-.5H.75a.75.75 0 0 1 0-1.5H3V7.258L.971 6.446a.75.75 0 0 1 .558-1.392l1.967.787c.265-.33.62-.583 1.03-.722a1.677 1.677 0 0 1-.026-.292V4.5c0-.951.38-1.814.995-2.444L4.72 1.28a.75.75 0 0 1 0-1.06Zm.53 6.28a.75.75 0 0 0-.75.75V11a3.5 3.5 0 1 0 7 0V7.25a.75.75 0 0 0-.75-.75ZM6.173 5h3.654A.172.172 0 0 0 10 4.827V4.5a2 2 0 1 0-4 0v.327c0 .096.077.173.173.173Z", fill: "currentColor" },
], { size: 18 }), debugBadge);

const sidebar = h("nav", { class: "sidebar", "aria-label": "Workflows" });
const main = h("main", { class: "main", tabindex: "-1" });
const toasts = h("div", { class: "toasts", role: "status", "aria-live": "polite" });
const dock = h("section", { class: "debug-dock", hidden: true, "aria-label": "Network debug panel" });
const layout = h("div", { class: "layout" }, sidebar, main);
const splitter = createSplitter(layout);
layout.append(splitter.element);

replace(document.body,
    h("header", { class: "topbar" },
        h("span", { class: "brand" }, playIcon(), "Actions"),
        repoPicker.element,
        h("span", { class: "spacer" }),
        refreshButton,
        debugButton,
    ),
    repoPicker.popover,
    layout,
    dock,
    toasts,
);

const debug = createDebugPanel(dock);
const syncDebugButton = () => {
    debugButton.classList.toggle("active", debug.visible);
    debugButton.setAttribute("aria-pressed", String(debug.visible));
};
document.addEventListener("debug-visibility", () => setTimeout(syncDebugButton));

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
    repoPicker.setRepo(state.repo);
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
    state.triggers = {};
    state.triggerFilter = "";
    renderSidebar();
    loadTriggers(state.repo, initiator);
}

// Trigger filters are a nice-to-have: load them after the sidebar and ignore failures.
async function loadTriggers(repo, initiator) {
    try {
        const { triggers } = await api.get("/api/workflow-triggers", { repo }, initiator);
        if (state.repo !== repo) return;
        state.triggers = triggers;
        renderSidebar();
    } catch {
        // Leave the sidebar without trigger filters.
    }
}

const TRIGGER_LABELS = [
    [["pull_request", "pull_request_target"], "PR", "Runs on pull requests"],
    [["push"], "Push", "Runs on push"],
    [["schedule"], "Cron", "Runs on a schedule"],
    [["workflow_dispatch"], "Manual", "Can be run manually"],
    [["workflow_call"], "Reusable", "Called by other workflows"],
];

function workflowTriggerLabels(workflow) {
    const events = state.triggers[workflow.path] ?? [];
    return TRIGGER_LABELS.filter(([keys]) => keys.some((key) => events.includes(key)));
}

function renderSidebar() {
    const item = (label, workflowId, extra) => h("button", {
        class: ["nav-item", state.workflowId === workflowId && !state.runId && "active", extra?.disabled && "disabled"],
        title: extra?.title ?? label,
        "on:click": () => showWorkflow(workflowId),
    }, extra?.icon ?? null, h("span", { class: "nav-label" }, label), extra?.disabled ? h("wa-badge", { variant: "neutral", appearance: "outlined" }, "Disabled") : null);

    const workflowItem = (wf) => {
        const events = state.triggers[wf.path];
        const title = events?.length ? `${wf.path}\non: ${events.join(", ")}` : wf.path;
        return item(wf.name, wf.id, { disabled: wf.state !== "active", title });
    };
    const available = TRIGGER_LABELS.filter((entry) => state.workflows.some((wf) => workflowTriggerLabels(wf).includes(entry)));
    if (state.triggerFilter && !available.some(([, label]) => label === state.triggerFilter)) state.triggerFilter = "";
    const matches = (wf) => !state.triggerFilter || workflowTriggerLabels(wf).some(([, label]) => label === state.triggerFilter);
    const all = groupWorkflows(state.workflows);
    const groups = { repository: all.repository.filter(matches), managed: all.managed.filter(matches) };

    const chip = (label, title) => h("button", {
        class: ["trigger-badge", "trigger-chip", state.triggerFilter === label && "active"],
        title: state.triggerFilter === label ? "Show all workflows" : `Only show workflows that ${title.toLowerCase().replace(/^runs/, "run").replace(/^can be/, "can be").replace(/^called/, "are called")}`,
        "aria-pressed": String(state.triggerFilter === label),
        "on:click": () => { state.triggerFilter = state.triggerFilter === label ? "" : label; renderSidebar(); },
    }, label);
    const chips = available.length > 1
        ? h("div", { class: ["trigger-filter", state.triggerFilter && "filtering"], role: "group", "aria-label": "Filter workflows by trigger" },
            available.map(([, label, title]) => chip(label, title)))
        : null;

    replace(sidebar,
        item("All workflows", null, { icon: sidebarIcon(SIDEBAR_ICONS.play) }),
        h("hr", { class: "sidebar-divider" }),
        h("div", { class: "sidebar-section" }, sidebarIcon(SIDEBAR_ICONS.workflow), "Workflows"),
        chips,
        groups.repository.length
            ? groups.repository.map(workflowItem)
            : h("p", { class: "muted small" }, state.triggerFilter ? `No ${state.triggerFilter} workflows.` : "No workflows found."),
        groups.managed.length ? [
            h("div", { class: "sidebar-section", title: "Workflows run by GitHub features such as Copilot, Dependabot, CodeQL and Pages" }, sidebarIcon(SIDEBAR_ICONS.github), "Managed by GitHub"),
            groups.managed.map(workflowItem),
        ] : null,
    );
}

// GitHub octicons (MIT): play, workflow, mark-github.
const SIDEBAR_ICONS = {
    play: "M8 0a8 8 0 1 1 0 16A8 8 0 0 1 8 0ZM1.5 8a6.5 6.5 0 1 0 13 0 6.5 6.5 0 0 0-13 0Zm4.879-2.773 4.264 2.559a.25.25 0 0 1 0 .428l-4.264 2.559A.25.25 0 0 1 6 10.559V5.442a.25.25 0 0 1 .379-.215Z",
    workflow: "M0 1.75C0 .784.784 0 1.75 0h3.5C6.216 0 7 .784 7 1.75v3.5A1.75 1.75 0 0 1 5.25 7H4v4a1 1 0 0 0 1 1h4v-1.25C9 9.784 9.784 9 10.75 9h3.5c.966 0 1.75.784 1.75 1.75v3.5A1.75 1.75 0 0 1 14.25 16h-3.5A1.75 1.75 0 0 1 9 14.25v-.75H5A2.5 2.5 0 0 1 2.5 11V7h-.75A1.75 1.75 0 0 1 0 5.25Zm1.75-.25a.25.25 0 0 0-.25.25v3.5c0 .138.112.25.25.25h3.5a.25.25 0 0 0 .25-.25v-3.5a.25.25 0 0 0-.25-.25Zm9 9a.25.25 0 0 0-.25.25v3.5c0 .138.112.25.25.25h3.5a.25.25 0 0 0 .25-.25v-3.5a.25.25 0 0 0-.25-.25Z",
    github: "M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z",
};

function sidebarIcon(d) {
    return svg("0 0 16 16", [{ d, fill: "currentColor" }], { size: 16, className: "sidebar-icon" });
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
            h("wa-button", { variant: "brand", "on:click": () => repoPicker.open() }, "Select repository")));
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
        workflow && workflow.state === "active" && !isManagedWorkflow(workflow)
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
    if (isManagedWorkflow(workflow)) return managedConfigLine(workflow);
    return filePathLine(workflow, workflow.path);
}

function filePathLine(workflow, filePath, prefix) {
    const repoPath = `${state.repo}/${filePath}`;
    return h("div", { class: "path-line" },
        prefix ?? null,
        h("button", { class: "path-link mono small", type: "button", title: `View ${filePath}`, "on:click": () => openWorkflowFile({ repo: state.repo, workflow, filePath, notify }) }, shortPath(filePath)),
        h("button", { class: "icon-btn", type: "button", title: `Copy ${repoPath}`, "aria-label": "Copy repository path", "on:click": async () => {
            notify((await copyText(repoPath)) ? `Copied ${repoPath}` : "Copy failed");
        } }, copyIcon()),
        h("a", { class: "icon-btn", href: githubUrl(`blob/HEAD/${filePath}`), target: "_blank", rel: "noreferrer", title: "View on GitHub", "aria-label": "View on GitHub" }, externalIcon()),
    );
}

// Managed workflows have no YAML; link the repository config that drives them, if any.
const managedConfigCache = new Map();

function managedConfigLine(workflow) {
    const line = h("div", { class: "path-line" }, h("span", { class: "muted small" }, "Managed by GitHub"));
    const key = `${state.repo}#${workflow.id}`;
    const repo = state.repo;
    if (!managedConfigCache.has(key)) {
        managedConfigCache.set(key, api.get("/api/workflow-config", { repo, workflow: workflow.id }, "workflow config")
            .catch(() => ({ path: null })));
    }
    managedConfigCache.get(key).then((config) => {
        if (!line.isConnected || state.repo !== repo) return;
        line.replaceWith(config.path
            ? filePathLine(workflow, config.path, h("span", { class: "muted small" }, "Managed by GitHub · configured in"))
            : h("div", { class: "path-line" }, h("span", { class: "muted small", title: workflow.path }, "Managed by GitHub · no configuration file in this repository")));
    });
    return line;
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
                    h("div", { class: "run-title-line" },
                        h("h1", {}, run.displayTitle || run.name, h("span", { class: "muted" }, ` #${run.runNumber}`)),
                        h("a", { class: "icon-btn", href: run.htmlUrl, target: "_blank", rel: "noreferrer", title: "Open on GitHub", "aria-label": "Open on GitHub" }, externalIcon()),
                    ),
                    h("div", { class: "muted small" }, run.name, run.runAttempt > 1 ? ` · attempt ${run.runAttempt}` : ""),
                ),
            ),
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

// ---------- Agent commands & debug stream ----------

openEvents({
    debug: (event) => {
        debug.onEvent(event);
        const pending = debug.pendingCount();
        debugBadge.hidden = pending === 0;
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
    repoPicker.refresh();
    if (!context.repo) {
        replace(sidebar);
        renderMain("boot");
        repoPicker.open();
        return;
    }
    if (!(await setRepo(context.repo, "boot"))) return;
    state.workflowId = context.workflowId ?? null;
    state.runId = context.runId ?? null;
    renderSidebar();
    renderMain("boot");
})();
