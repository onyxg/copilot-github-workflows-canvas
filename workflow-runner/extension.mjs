// Extension: workflow-runner
// GitHub Actions-style workflow runner and viewer with a debug network panel.
// Wiring only: the HTTP server lives in src/server.mjs, gh access in src/github.mjs.

import { CanvasError, createCanvas, joinSession } from "@microsoft/copilot-sdk/extension";
import manifest from "./extension.json" with { type: "json" };
import { listEntries } from "./src/debug.mjs";
import { detectRepo } from "./src/github.mjs";
import { readPrefs } from "./src/prefs.mjs";
import { startCanvasServer } from "./src/server.mjs";

const [declaration] = manifest.canvases;
const instances = new Map(); // instanceId -> server handle (per panel, ephemeral)
let session;

function log(message, level = "error") {
    session?.log(message, { level, ephemeral: true });
}

function requireInstance(instanceId) {
    const instance = instances.get(instanceId);
    if (!instance) throw new CanvasError("not_open", "This canvas instance is not open.");
    return instance;
}

function sendCommand(instanceId, name, data = {}) {
    const delivered = requireInstance(instanceId).command(name, data);
    if (!delivered) throw new CanvasError("not_connected", "The canvas page is not connected yet. Try again in a moment.");
    return { ok: true, ...data };
}

async function defaultRepo(input) {
    if (input?.repo) return input.repo;
    const detected = await detectRepo(process.cwd());
    if (detected) return detected;
    const prefs = await readPrefs();
    return prefs.recentRepos[0] ?? null;
}

const actionHandlers = {
    get_view: ({ instanceId }) => requireInstance(instanceId).getState(),
    show_workflow: ({ instanceId, input }) =>
        sendCommand(instanceId, "show_workflow", { repo: input?.repo ?? null, workflowId: input?.workflowId ?? null }),
    show_run: ({ instanceId, input }) =>
        sendCommand(instanceId, "show_run", { repo: input?.repo ?? null, runId: input.runId }),
    refresh: ({ instanceId }) => sendCommand(instanceId, "refresh"),
    get_debug_log: ({ input }) => {
        let entries = listEntries();
        if (input?.failedOnly) entries = entries.filter((entry) => entry.state === "failed");
        return { entries: entries.slice(-(input?.limit ?? 50)) };
    },
};

session = await joinSession({
    canvases: {
        definitions: [
            createCanvas({
                ...declaration,
                actions: declaration.actions.map((action) => ({ ...action, handler: actionHandlers[action.name] })),
                open: async (ctx) => {
                    const input = ctx.input ?? {};
                    let instance = instances.get(ctx.instanceId);
                    if (instance) {
                        if (input.runId) instance.command("show_run", { repo: input.repo ?? null, runId: input.runId });
                        else if (input.repo || input.workflowId) {
                            instance.command("show_workflow", { repo: input.repo ?? null, workflowId: input.workflowId ?? null });
                        }
                    } else {
                        const repo = await defaultRepo(input);
                        instance = await startCanvasServer({
                            instanceId: ctx.instanceId,
                            initial: { repo, workflowId: input.workflowId ?? null, runId: input.runId ?? null },
                            log,
                        });
                        instances.set(ctx.instanceId, instance);
                    }
                    const { repo } = instance.getState();
                    return { title: repo ? `GitHub Workflows · ${repo}` : "GitHub Workflows", url: instance.url };
                },
                onClose: async (ctx) => {
                    const instance = instances.get(ctx.instanceId);
                    if (instance) {
                        instances.delete(ctx.instanceId);
                        await instance.close();
                    }
                },
            }),
        ],
    },
});
