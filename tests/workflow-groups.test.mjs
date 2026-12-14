import { test } from "node:test";
import assert from "node:assert/strict";
import { groupWorkflows, isManagedWorkflow } from "../workflow-runner/ui/workflow-groups.js";

const wf = (id, path, state = "active") => ({ id, name: `wf${id}`, path, state });

test("dynamic/ paths are GitHub-managed", () => {
    assert.equal(isManagedWorkflow(wf(1, "dynamic/copilot-swe-agent/copilot")), true);
    assert.equal(isManagedWorkflow(wf(2, ".github/workflows/ci.yml")), false);
    assert.equal(isManagedWorkflow({}), false);
});

test("groups managed workflows separately and sinks disabled ones in each group", () => {
    const groups = groupWorkflows([
        wf(1, ".github/workflows/old.yml", "disabled_manually"),
        wf(2, "dynamic/dependabot/dependabot-updates"),
        wf(3, ".github/workflows/ci.yml"),
        wf(4, "dynamic/github-code-scanning/codeql", "disabled_manually"),
        wf(5, "dynamic/copilot-swe-agent/copilot"),
    ]);
    assert.deepEqual(groups.repository.map((w) => w.id), [3, 1]);
    assert.deepEqual(groups.managed.map((w) => w.id), [2, 5, 4]);
});

test("tolerates a missing list", () => {
    assert.deepEqual(groupWorkflows(undefined), { repository: [], managed: [] });
});
