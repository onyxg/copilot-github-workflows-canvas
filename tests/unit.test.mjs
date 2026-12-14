import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";

import { redact } from "../workflow-runner/src/debug.mjs";
import { normalizeLayout, readPrefs, rememberRepo, saveLayout } from "../workflow-runner/src/prefs.mjs";
import { parseDispatchInputs, parseTriggers } from "../workflow-runner/src/workflow-inputs.mjs";
import { managedConfigCandidates, validateRef, validateRepo } from "../workflow-runner/src/workflows.mjs";

describe("validateRepo", () => {
    test("accepts owner/name", () => assert.equal(validateRepo("octo/demo.js"), "octo/demo.js"));
    for (const bad of ["octo", "octo/demo/extra", "../etc", "octo/..", "-x/ y", 42]) {
        test(`rejects ${JSON.stringify(bad)}`, () => assert.throws(() => validateRepo(bad), /owner\/name/));
    }
});

describe("validateRef", () => {
    test("accepts branch names", () => assert.equal(validateRef("feature/a-b_1"), "feature/a-b_1"));
    for (const bad of ["", "-rf", "a..b", "a b", "a:b", "a~1"]) {
        test(`rejects ${JSON.stringify(bad)}`, () => assert.throws(() => validateRef(bad)));
    }
});

describe("parseTriggers", () => {
    test("reads map, list and string forms of on:", () => {
        assert.deepEqual(parseTriggers("on:\n  pull_request:\n  push:\n    branches: [main]\n"), ["pull_request", "push"]);
        assert.deepEqual(parseTriggers("on: [push, workflow_dispatch]\n"), ["push", "workflow_dispatch"]);
        assert.deepEqual(parseTriggers("on: schedule\n"), ["schedule"]);
    });

    test("returns no triggers for invalid YAML", () => {
        assert.deepEqual(parseTriggers("on: [unclosed\n"), []);
    });
});

describe("parseDispatchInputs", () => {
    test("reads typed inputs", () => {
        const result = parseDispatchInputs(`
on:
  workflow_dispatch:
    inputs:
      env:
        type: choice
        options: [dev, prod]
        default: dev
        required: true
      dry:
        type: boolean
        default: "true"
      note:
        description: Free text
`);
        assert.equal(result.dispatchable, true);
        assert.deepEqual(result.inputs.map((i) => [i.name, i.type, i.default]), [
            ["env", "choice", "dev"],
            ["dry", "boolean", true],
            ["note", "string", null],
        ]);
        assert.deepEqual(result.inputs[0].options, ["dev", "prod"]);
        assert.equal(result.inputs[0].required, true);
    });

    test("supports string and list triggers", () => {
        assert.equal(parseDispatchInputs("on: workflow_dispatch").dispatchable, true);
        assert.equal(parseDispatchInputs("on: [push, workflow_dispatch]").dispatchable, true);
    });

    test("reports non-dispatchable workflows", () => {
        assert.deepEqual(parseDispatchInputs("on: push"), { dispatchable: false, inputs: [] });
    });

    test("throws on invalid YAML", () => assert.throws(() => parseDispatchInputs("on: [unclosed"), /Could not parse/));
});

describe("redact", () => {
    test("masks tokens", () => {
        const text = redact("ghp_abcdefghijklmnopqrstuvwxyz0123 Bearer abcdefghijklmnop url?token=secret&x=1");
        assert.doesNotMatch(text, /ghp_abc|abcdefghijklmnop|secret/);
        assert.match(text, /x=1/);
    });
});

describe("prefs", () => {
    let home;
    before(async () => {
        home = await mkdtemp(join(tmpdir(), "wr-prefs-"));
        process.env.COPILOT_HOME = home;
    });
    after(() => rm(home, { recursive: true, force: true }));

    test("normalizeLayout clamps width and defaults", () => {
        assert.deepEqual(normalizeLayout({ sidebarWidth: 9000, sidebarCollapsed: true }), { sidebarWidth: 480, sidebarCollapsed: true });
        assert.deepEqual(normalizeLayout({ sidebarWidth: 10 }), { sidebarWidth: 180, sidebarCollapsed: false });
        assert.deepEqual(normalizeLayout(null), { sidebarWidth: 240, sidebarCollapsed: false });
    });

    test("persists layout and recent repos", async () => {
        assert.deepEqual(await readPrefs(), { recentRepos: [], layout: { sidebarWidth: 240, sidebarCollapsed: false } });
        await saveLayout({ sidebarWidth: 300 });
        await rememberRepo("octo/a");
        await rememberRepo("octo/b");
        await rememberRepo("OCTO/a");
        const prefs = await readPrefs();
        assert.deepEqual(prefs.recentRepos, ["OCTO/a", "octo/b"]);
        assert.equal(prefs.layout.sidebarWidth, 300);
    });
});

describe("managedConfigCandidates", () => {
    test("maps GitHub-managed workflows to their repository config files", () => {
        assert.deepEqual(managedConfigCandidates("dynamic/dependabot/dependabot-updates"), [".github/dependabot.yml", ".github/dependabot.yaml"]);
        assert.deepEqual(managedConfigCandidates("dynamic/copilot-swe-agent/copilot"), [".github/workflows/copilot-setup-steps.yml", ".github/workflows/copilot-setup-steps.yaml"]);
        assert.deepEqual(managedConfigCandidates("dynamic/github-code-scanning/codeql"), []);
        assert.deepEqual(managedConfigCandidates(".github/workflows/ci.yml"), []);
    });
});
