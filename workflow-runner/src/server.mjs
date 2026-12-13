// Per-instance loopback HTTP server: serves the UI, the vendored Web Awesome assets,
// a JSON API backed by `gh`, and a Server-Sent Events stream for debug entries and
// agent-initiated commands.

import { randomBytes, timingSafeEqual } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { clearEntries, listEntries, subscribe } from "./debug.mjs";
import { GhError } from "./github.mjs";
import { readPrefs, rememberRepo, saveLayout } from "./prefs.mjs";
import {
    ValidationError, dispatchWorkflow, getDispatchForm, getJobLog, getRepo, getRun, getWorkflowConfig, getWorkflowTriggers,
    getWorkflowFile, listRepos, listRuns,
    listWorkflows, validateRepo,
} from "./workflows.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const STATIC_ROOTS = {
    "/ui/": join(ROOT, "ui"),
    "/wa/": join(ROOT, "vendor", "webawesome"),
};
const MIME = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".woff2": "font/woff2",
    ".png": "image/png",
};
const MAX_BODY = 256 * 1024;

function sendJson(res, status, value) {
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    res.end(JSON.stringify(value));
}

async function serveFile(res, root, relative) {
    const target = normalize(join(root, relative));
    if (target !== root && !target.startsWith(root + sep)) {
        res.writeHead(403).end();
        return;
    }
    try {
        const info = await stat(target);
        if (!info.isFile()) throw new Error("not a file");
        res.writeHead(200, {
            "Content-Type": MIME[extname(target)] ?? "application/octet-stream",
            "Content-Length": info.size,
            "Cache-Control": root === STATIC_ROOTS["/wa/"] ? "max-age=3600" : "no-cache",
        });
        createReadStream(target).pipe(res);
    } catch {
        res.writeHead(404).end();
    }
}

function readJsonBody(req) {
    return new Promise((resolve, reject) => {
        if (!/^application\/json\b/i.test(req.headers["content-type"] ?? "")) {
            reject(new ValidationError("Expected a JSON request body."));
            return;
        }
        let size = 0;
        const chunks = [];
        req.on("data", (chunk) => {
            size += chunk.length;
            if (size > MAX_BODY) {
                reject(new ValidationError("Request body is too large."));
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on("end", () => {
            try {
                resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"));
            } catch {
                reject(new ValidationError("Request body is not valid JSON."));
            }
        });
        req.on("error", reject);
    });
}

function tokensMatch(expected, provided) {
    if (typeof provided !== "string") return false;
    const a = Buffer.from(expected);
    const b = Buffer.from(provided);
    return a.length === b.length && timingSafeEqual(a, b);
}

function initiatorFrom(req) {
    const value = String(req.headers["x-initiator"] ?? "ui").replace(/[^\w .:#/-]/g, "").slice(0, 80);
    return value || "ui";
}

/**
 * @param {{ instanceId: string, initial: { repo: string|null, workflowId?: number|null, runId?: number|null }, log: (msg: string) => void }} options
 */
export async function startCanvasServer({ instanceId, initial, log }) {
    const token = randomBytes(24).toString("base64url");
    const clients = new Set();
    let port = 0;
    let state = { ...initial };

    const broadcast = (event, data) => {
        const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
        for (const client of clients) client.write(payload);
    };
    const unsubscribe = subscribe((event) => broadcast("debug", event));

    async function handleApi(req, res, url) {
        const initiator = initiatorFrom(req);
        const params = url.searchParams;
        const route = `${req.method} ${url.pathname}`;
        switch (route) {
            case "GET /api/context": {
                const prefs = await readPrefs();
                return sendJson(res, 200, { instanceId, ...state, recentRepos: prefs.recentRepos, layout: prefs.layout });
            }
            case "POST /api/layout": {
                const prefs = await saveLayout(await readJsonBody(req));
                return sendJson(res, 200, { layout: prefs.layout });
            }
            case "GET /api/repos":
                return sendJson(res, 200, { repos: await listRepos({ initiator }) });
            case "POST /api/repo": {
                const body = await readJsonBody(req);
                validateRepo(body.repo);
                const repo = await getRepo(body.repo, { initiator });
                state = { repo: repo.fullName, workflowId: null, runId: null };
                const prefs = await rememberRepo(repo.fullName);
                return sendJson(res, 200, { repo, recentRepos: prefs.recentRepos });
            }
            case "GET /api/repo-info":
                return sendJson(res, 200, await getRepo(params.get("repo"), { initiator }));
            case "GET /api/workflows":
                return sendJson(res, 200, { workflows: await listWorkflows(params.get("repo"), { initiator }) });
            case "GET /api/runs":
                return sendJson(res, 200, await listRuns(params.get("repo"), {
                    workflowId: params.get("workflow") || undefined,
                    status: params.get("status") || undefined,
                    branch: params.get("branch") || undefined,
                    event: params.get("event") || undefined,
                    actor: params.get("actor") || undefined,
                    page: params.get("page") || undefined,
                }, { initiator }));
            case "GET /api/run":
                return sendJson(res, 200, await getRun(params.get("repo"), params.get("id"), { initiator }));
            case "GET /api/job-log":
                return sendJson(res, 200, await getJobLog(params.get("repo"), params.get("job"), { initiator }));
            case "GET /api/workflow-file":
                return sendJson(res, 200, await getWorkflowFile(
                    params.get("repo"), params.get("workflow"), params.get("ref") || undefined, { initiator },
                ));
            case "GET /api/workflow-triggers":
                return sendJson(res, 200, await getWorkflowTriggers(params.get("repo"), { initiator }));
            case "GET /api/workflow-config":
                return sendJson(res, 200, await getWorkflowConfig(params.get("repo"), params.get("workflow"), { initiator }));
            case "GET /api/dispatch-form":
                return sendJson(res, 200, await getDispatchForm(
                    params.get("repo"), params.get("workflow"), params.get("ref") || undefined, { initiator },
                ));
            case "POST /api/dispatch": {
                const body = await readJsonBody(req);
                return sendJson(res, 200, await dispatchWorkflow(body.repo, body.workflowId, body.ref, body.inputs, { initiator }));
            }
            case "POST /api/view": {
                const body = await readJsonBody(req);
                state = {
                    repo: typeof body.repo === "string" ? body.repo : state.repo,
                    workflowId: Number.isSafeInteger(body.workflowId) ? body.workflowId : null,
                    runId: Number.isSafeInteger(body.runId) ? body.runId : null,
                };
                return sendJson(res, 200, { ok: true });
            }
            case "GET /api/debug":
                return sendJson(res, 200, { entries: listEntries() });
            case "POST /api/debug/clear":
                clearEntries();
                return sendJson(res, 200, { ok: true });
            case "GET /api/events": {
                res.writeHead(200, {
                    "Content-Type": "text/event-stream; charset=utf-8",
                    "Cache-Control": "no-store",
                    Connection: "keep-alive",
                });
                res.write(": connected\n\n");
                clients.add(res);
                const heartbeat = setInterval(() => res.write(": ping\n\n"), 25_000);
                req.on("close", () => {
                    clearInterval(heartbeat);
                    clients.delete(res);
                });
                return undefined;
            }
            default:
                return sendJson(res, 404, { error: "Not found." });
        }
    }

    const server = createServer(async (req, res) => {
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("Referrer-Policy", "no-referrer");
        const expectedHost = `127.0.0.1:${port}`;
        if (req.headers.host !== expectedHost && req.headers.host !== `localhost:${port}`) {
            res.writeHead(421).end();
            return;
        }
        const url = new URL(req.url ?? "/", `http://${expectedHost}`);
        try {
            if (url.pathname.startsWith("/api/")) {
                const provided = url.pathname === "/api/events" ? url.searchParams.get("token") : req.headers["x-canvas-token"];
                if (!tokensMatch(token, provided)) {
                    sendJson(res, 401, { error: "Unauthorized." });
                    return;
                }
                await handleApi(req, res, url);
                return;
            }
            if (req.method !== "GET" && req.method !== "HEAD") {
                res.writeHead(405).end();
                return;
            }
            if (url.pathname === "/" || url.pathname === "/index.html") {
                await serveFile(res, STATIC_ROOTS["/ui/"], "index.html");
                return;
            }
            for (const [prefix, root] of Object.entries(STATIC_ROOTS)) {
                if (url.pathname.startsWith(prefix)) {
                    await serveFile(res, root, decodeURIComponent(url.pathname.slice(prefix.length)));
                    return;
                }
            }
            res.writeHead(404).end();
        } catch (error) {
            const status = error instanceof ValidationError ? 400 : error instanceof GhError ? 502 : 500;
            if (status === 500) log(`workflow-runner: ${error?.stack ?? error}`);
            if (!res.headersSent) {
                sendJson(res, status, {
                    error: status === 500 ? "Unexpected error. See the extension log for details." : error.message,
                    githubStatus: error instanceof GhError ? error.status || null : null,
                });
            }
        }
    });

    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = server.address().port;

    return {
        url: `http://127.0.0.1:${port}/#token=${token}`,
        getState: () => ({ ...state }),
        command(name, data) {
            broadcast("command", { name, ...data });
            return clients.size;
        },
        async close() {
            unsubscribe();
            for (const client of clients) client.end();
            clients.clear();
            await new Promise((resolve) => server.close(() => resolve()));
        },
    };
}
