// Thin wrapper around the GitHub CLI. Every call goes through `gh api` via execFile
// (no shell), and is recorded in the debug log.

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";
import { finishEntry, startEntry } from "./debug.mjs";

const EXTRA_PATHS = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"];

let ghBinary;

function resolveGh() {
    if (ghBinary) return ghBinary;
    const dirs = [...(process.env.PATH ?? "").split(delimiter), ...EXTRA_PATHS].filter(Boolean);
    const name = process.platform === "win32" ? "gh.exe" : "gh";
    ghBinary = dirs.map((dir) => join(dir, name)).find((candidate) => existsSync(candidate)) ?? name;
    return ghBinary;
}

function ghEnv() {
    const path = [...new Set([...(process.env.PATH ?? "").split(delimiter), ...EXTRA_PATHS].filter(Boolean))].join(delimiter);
    return {
        ...process.env,
        PATH: path,
        GH_PROMPT_DISABLED: "1",
        GH_NO_UPDATE_NOTIFIER: "1",
        NO_COLOR: "1",
        CLICOLOR: "0",
    };
}

export class GhError extends Error {
    constructor(message, status) {
        super(message);
        this.status = status;
    }
}

function parseFailure(stderr, stdout) {
    const statusMatch = /HTTP (\d{3})/.exec(stderr);
    const status = statusMatch ? Number(statusMatch[1]) : 0;
    let message = stderr.split("\n").find((line) => line.trim()) ?? "gh command failed";
    try {
        const body = JSON.parse(stdout);
        if (body?.message) message = body.message;
    } catch {
        // stdout is not JSON; keep the stderr summary.
    }
    message = message.replace(/^gh:\s*/, "");
    if (/auth login|not logged in|authentication/i.test(stderr)) {
        message = "GitHub CLI is not authenticated. Run `gh auth login` and try again.";
    }
    return new GhError(message, status);
}

/**
 * Run `gh api` against a REST path.
 * @param {string} path REST path without leading slash, query already encoded.
 * @param {{ method?: string, body?: unknown, raw?: boolean, initiator?: string, timeoutMs?: number }} options
 */
export function ghApi(path, { method = "GET", body, raw = false, initiator, timeoutMs = 30_000 } = {}) {
    const args = ["api", path, "-X", method, "-H", "Accept: application/vnd.github+json"];
    if (raw) args.push("--allow-escape-sequences");
    if (body !== undefined) args.push("--input", "-");
    const entry = startEntry({ method, path, initiator, kind: raw ? "text" : "json" });

    return new Promise((resolve, reject) => {
        const child = execFile(
            resolveGh(),
            args,
            { env: ghEnv(), timeout: timeoutMs, maxBuffer: 128 * 1024 * 1024, encoding: "utf8", windowsHide: true },
            (error, stdout, stderr) => {
                const bytes = Buffer.byteLength(stdout ?? "");
                if (error) {
                    let failure;
                    if (error.code === "ENOENT") {
                        failure = new GhError("GitHub CLI (gh) was not found. Install it from https://cli.github.com.", 0);
                    } else if (error.killed) {
                        failure = new GhError(`Request timed out after ${Math.round(timeoutMs / 1000)}s.`, 0);
                    } else {
                        failure = parseFailure(stderr ?? "", stdout ?? "");
                    }
                    finishEntry(entry, { status: failure.status || null, bytes, error: failure.message });
                    reject(failure);
                    return;
                }
                const status = method !== "GET" && !stdout.trim() ? 204 : 200;
                finishEntry(entry, { status, bytes });
                if (raw) {
                    resolve(stdout);
                    return;
                }
                if (!stdout.trim()) {
                    resolve(null);
                    return;
                }
                try {
                    resolve(JSON.parse(stdout));
                } catch {
                    reject(new GhError("GitHub returned an unreadable response.", status));
                }
            },
        );
        if (body !== undefined) {
            child.stdin.end(JSON.stringify(body));
        }
    });
}

/** Resolve `owner/name` from the GitHub remote of the git checkout in `cwd`, or null. */
export function detectRepo(cwd) {
    return new Promise((resolve) => {
        execFile(
            "git",
            ["remote", "get-url", "origin"],
            { cwd, env: ghEnv(), timeout: 10_000, encoding: "utf8", windowsHide: true },
            (error, stdout) => {
                if (error) {
                    resolve(null);
                    return;
                }
                const match = /github\.com[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec((stdout ?? "").trim());
                resolve(match ? `${match[1]}/${match[2]}` : null);
            },
        );
    });
}
