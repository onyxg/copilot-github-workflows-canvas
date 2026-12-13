// In-memory request log for the debug (network) panel.
// Records request metadata only: operation, method, endpoint, status, timing and size.
// Request bodies, response bodies, workflow inputs, logs and credentials are never stored.

const MAX_ENTRIES = 500;
const entries = [];
const listeners = new Set();
let nextId = 1;

export function redact(text) {
    return String(text ?? "")
        .replace(/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, "[redacted]")
        .replace(/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, "[redacted]")
        .replace(/\b(Bearer|token)\s+[A-Za-z0-9._-]{12,}/gi, "$1 [redacted]")
        .replace(/([?&](?:token|access_token|sig|signature|jwt)=)[^&\s]+/gi, "$1[redacted]");
}

export function startEntry({ method, path, initiator, kind }) {
    const entry = {
        id: nextId++,
        method,
        path: redact(path),
        url: `https://api.github.com/${redact(path).replace(/^\//, "")}`,
        kind: kind ?? "json",
        initiator: initiator ?? "unknown",
        command: `gh api${method === "GET" ? "" : ` -X ${method}`} ${redact(path)}`,
        startedAt: Date.now(),
        status: null,
        state: "pending",
        durationMs: null,
        bytes: null,
        error: null,
    };
    push(entry);
    return entry;
}

export function finishEntry(entry, { status, bytes, error }) {
    entry.status = status;
    entry.bytes = bytes ?? 0;
    entry.durationMs = Date.now() - entry.startedAt;
    entry.state = error ? "failed" : "done";
    entry.error = error ? redact(error).slice(0, 300) : null;
    emit({ type: "update", entry });
}

function push(entry) {
    entries.push(entry);
    if (entries.length > MAX_ENTRIES) entries.splice(0, entries.length - MAX_ENTRIES);
    emit({ type: "add", entry });
}

function emit(event) {
    for (const listener of listeners) {
        try {
            listener(event);
        } catch {
            // A broken listener must not affect request handling.
        }
    }
}

export function listEntries(limit = MAX_ENTRIES) {
    return entries.slice(-limit);
}

export function clearEntries() {
    entries.length = 0;
    emit({ type: "clear" });
}

export function subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
}
