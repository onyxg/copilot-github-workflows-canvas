// Splits workflows into repository-defined ones and GitHub-managed ones
// (Copilot cloud agent, Dependabot, CodeQL default setup, Pages, ...),
// which GitHub reports with a `dynamic/` path instead of `.github/workflows/`.

export function isManagedWorkflow(workflow) {
    return typeof workflow?.path === "string" && workflow.path.startsWith("dynamic/");
}

// Active workflows first; disabled ones sink to the bottom, keeping API order otherwise.
export function sortWorkflows(workflows) {
    const active = workflows.filter((wf) => wf.state === "active");
    return [...active, ...workflows.filter((wf) => wf.state !== "active")];
}

export function groupWorkflows(workflows) {
    const list = Array.isArray(workflows) ? workflows : [];
    return {
        repository: sortWorkflows(list.filter((wf) => !isManagedWorkflow(wf))),
        managed: sortWorkflows(list.filter(isManagedWorkflow)),
    };
}
