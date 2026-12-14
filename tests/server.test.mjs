// Drives the canvas HTTP server end to end against a fake `gh` on PATH.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, test } from "node:test";

const fakeBin = fileURLToPath(new URL("./fixtures/bin", import.meta.url));
process.env.PATH = `${fakeBin}${delimiter}${process.env.PATH}`;

const { startCanvasServer } = await import("../workflow-runner/src/server.mjs");

describe("canvas server", () => {
    let home;
    let server;
    let base;
    let token;

    const api = (path, init = {}) => fetch(`${base}${path}`, {
        ...init,
        headers: { "x-canvas-token": token, "content-type": "application/json", ...init.headers },
    });

    before(async () => {
        home = await mkdtemp(join(tmpdir(), "wr-server-"));
        process.env.COPILOT_HOME = home;
        server = await startCanvasServer({ instanceId: "test", initial: { repo: "octo/demo" }, log: () => {} });
        const url = new URL(server.url);
        base = url.origin;
        token = new URLSearchParams(url.hash.slice(1)).get("token");
    });
    after(async () => {
        await server?.close();
        await rm(home, { recursive: true, force: true });
    });

    test("rejects requests without the token", async () => {
        const res = await fetch(`${base}/api/context`);
        assert.equal(res.status, 401);
    });

    test("serves the UI shell", async () => {
        const res = await fetch(`${base}/`);
        assert.equal(res.status, 200);
        assert.match(await res.text(), /<title>GitHub Workflows<\/title>/);
    });

    test("blocks path traversal", async () => {
        const res = await fetch(`${base}/ui/..%2f..%2fextension.mjs`);
        assert.ok([403, 404].includes(res.status));
    });

    test("returns context with default layout", async () => {
        const body = await (await api("/api/context")).json();
        assert.equal(body.repo, "octo/demo");
        assert.deepEqual(body.layout, { sidebarWidth: 240, sidebarCollapsed: false });
    });

    test("lists workflows via gh", async () => {
        const { workflows } = await (await api("/api/workflows?repo=octo/demo")).json();
        assert.deepEqual(workflows.map((w) => [w.name, w.state]), [["CI", "active"], ["Deploy", "disabled_manually"]]);
    });

    test("reads workflow triggers in one GraphQL call", async () => {
        const { triggers } = await (await api("/api/workflow-triggers?repo=octo/demo")).json();
        assert.deepEqual(triggers, { ".github/workflows/1.yml": ["push"] });
    });

    test("lists runs via gh", async () => {
        const body = await (await api("/api/runs?repo=octo/demo")).json();
        assert.equal(body.totalCount, 1);
        assert.deepEqual(body.runs.map((r) => [r.id, r.conclusion]), [[99, "success"]]);
    });

    test("validates input before calling gh", async () => {
        const res = await api("/api/workflows?repo=../etc");
        assert.equal(res.status, 400);
    });

    test("maps gh failures to 502", async () => {
        const res = await api("/api/repo-info?repo=octo/missing");
        assert.equal(res.status, 502);
        assert.equal((await res.json()).error, "Not Found");
    });

    test("records gh calls in the debug log", async () => {
        const { entries } = await (await api("/api/debug")).json();
        assert.ok(entries.some((e) => e.path.includes("actions/workflows")));
    });

    test("returns a workflow file with its outline", async () => {
        const body = await (await api("/api/workflow-file?repo=octo/demo&workflow=1")).json();
        assert.equal(body.workflow.path, ".github/workflows/1.yml");
        assert.match(body.source, /^name: CI\n/);
        assert.deepEqual(body.outline.map((n) => [n.label, n.line]), [["name", 1], ["on", 2], ["jobs", 5]]);
        assert.deepEqual(body.errors, []);
    });

    test("rejects workflows without a repository file", async () => {
        const res = await api("/api/workflow-file?repo=octo/demo&workflow=3");
        assert.equal(res.status, 400);
    });

    test("persists layout", async () => {
        const res = await api("/api/layout", { method: "POST", body: JSON.stringify({ sidebarWidth: 320, sidebarCollapsed: true }) });
        assert.deepEqual((await res.json()).layout, { sidebarWidth: 320, sidebarCollapsed: true });
    });
});
