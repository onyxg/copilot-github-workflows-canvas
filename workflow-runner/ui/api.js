// Loopback API client. The per-instance token is passed in the URL fragment so it
// is never sent to the server in a request line or Referer header.

const token = new URLSearchParams(location.hash.slice(1)).get("token") ?? "";

export class ApiError extends Error {
    constructor(message, status, githubStatus) {
        super(message);
        this.status = status;
        this.githubStatus = githubStatus;
    }
}

async function request(method, path, { params, body, initiator } = {}) {
    const url = new URL(path, location.origin);
    for (const [key, value] of Object.entries(params ?? {})) {
        if (value !== undefined && value !== null && value !== "") url.searchParams.set(key, String(value));
    }
    const headers = { "x-canvas-token": token };
    if (initiator) headers["x-initiator"] = initiator;
    if (body !== undefined) headers["content-type"] = "application/json";
    let response;
    try {
        response = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    } catch {
        throw new ApiError("Cannot reach the canvas server. It may have been restarted; reopen the canvas.", 0);
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new ApiError(data.error ?? `Request failed (${response.status})`, response.status, data.githubStatus);
    return data;
}

export const api = {
    get: (path, params, initiator) => request("GET", path, { params, initiator }),
    post: (path, body, initiator) => request("POST", path, { body, initiator }),
};

export function openEvents(handlers) {
    const source = new EventSource(`/api/events?token=${encodeURIComponent(token)}`);
    for (const [name, handler] of Object.entries(handlers)) {
        source.addEventListener(name, (event) => {
            try {
                handler(JSON.parse(event.data));
            } catch {
                // Ignore malformed events.
            }
        });
    }
    return source;
}
