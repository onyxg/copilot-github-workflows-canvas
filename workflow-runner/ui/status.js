// GitHub Actions-style status icons (inline SVG; no icon CDN).
import { h, svg } from "./dom.js";

const ICONS = {
    success: { color: "success", paths: [{ d: "M13.78 4.22a.75.75 0 0 1 0 1.06l-7.25 7.25a.75.75 0 0 1-1.06 0L2.22 9.28a.751.751 0 0 1 .018-1.042.751.751 0 0 1 1.042-.018L6 10.94l6.72-6.72a.75.75 0 0 1 1.06 0Z" }], circle: true },
    failure: { color: "danger", paths: [{ d: "M3.72 3.72a.75.75 0 0 1 1.06 0L8 6.94l3.22-3.22a.749.749 0 0 1 1.275.326.749.749 0 0 1-.215.734L9.06 8l3.22 3.22a.749.749 0 0 1-.326 1.275.749.749 0 0 1-.734-.215L8 9.06l-3.22 3.22a.751.751 0 0 1-1.042-.018.751.751 0 0 1-.018-1.042L6.94 8 3.72 4.78a.75.75 0 0 1 0-1.06Z" }], circle: true },
    cancelled: { color: "neutral", paths: [{ d: "M4.47.22A.749.749 0 0 1 5 0h6c.199 0 .389.079.53.22l4.25 4.25c.141.14.22.331.22.53v6a.749.749 0 0 1-.22.53l-4.25 4.25A.749.749 0 0 1 11 16H5a.749.749 0 0 1-.53-.22L.22 11.53A.749.749 0 0 1 0 11V5c0-.199.079-.389.22-.53Zm.84 1.28L1.5 5.31v5.38l3.81 3.81h5.38l3.81-3.81V5.31L10.69 1.5ZM8 4a.75.75 0 0 1 .75.75v3.5a.75.75 0 0 1-1.5 0v-3.5A.75.75 0 0 1 8 4Zm0 8a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z" }] },
    skipped: { color: "neutral", paths: [{ d: "M8 0a8 8 0 1 1 0 16A8 8 0 0 1 8 0ZM1.5 8a6.5 6.5 0 1 0 13 0 6.5 6.5 0 0 0-13 0Zm9.78-2.22-5.5 5.5a.749.749 0 0 1-1.275-.326.749.749 0 0 1 .215-.734l5.5-5.5a.751.751 0 0 1 1.042.018.751.751 0 0 1 .018 1.042Z" }] },
    queued: { color: "warning", paths: [{ tag: "circle", cx: "8", cy: "8", r: "6", fill: "none", stroke: "currentColor", "stroke-width": "2" }, { tag: "circle", cx: "8", cy: "8", r: "2", fill: "currentColor" }] },
    in_progress: { color: "warning", spin: true, paths: [{ tag: "circle", cx: "8", cy: "8", r: "6", fill: "none", stroke: "currentColor", "stroke-opacity": "0.25", "stroke-width": "2" }, { d: "M8 2a6 6 0 0 1 6 6", fill: "none", stroke: "currentColor", "stroke-width": "2", "stroke-linecap": "round" }] },
    neutral: { color: "neutral", paths: [{ tag: "circle", cx: "8", cy: "8", r: "6", fill: "none", stroke: "currentColor", "stroke-width": "2" }] },
};

const LABELS = {
    success: "Success", failure: "Failure", cancelled: "Cancelled", skipped: "Skipped", queued: "Queued",
    in_progress: "In progress", neutral: "Neutral", timed_out: "Timed out", action_required: "Action required",
    startup_failure: "Startup failure", stale: "Stale", waiting: "Waiting", pending: "Pending", requested: "Requested",
};

export function statusKey(status, conclusion) {
    if (status && status !== "completed") return status === "in_progress" ? "in_progress" : "queued";
    switch (conclusion) {
        case "success": return "success";
        case "failure": case "timed_out": case "startup_failure": return "failure";
        case "cancelled": case "action_required": case "stale": return "cancelled";
        case "skipped": return "skipped";
        default: return "neutral";
    }
}

export function statusLabel(status, conclusion) {
    return LABELS[status && status !== "completed" ? status : conclusion] ?? LABELS[statusKey(status, conclusion)];
}

export function statusIcon(status, conclusion, size = 16) {
    const key = statusKey(status, conclusion);
    const icon = ICONS[key];
    const label = statusLabel(status, conclusion);
    const graphic = svg("0 0 16 16", icon.paths.map((p) => (p.tag ? p : { fill: "currentColor", ...p })), {
        size: icon.circle ? size - 6 : size,
        className: icon.spin ? "spin" : undefined,
    });
    return h("span", {
        class: ["status-icon", `status-${icon.color}`, icon.circle && "status-filled"],
        style: { "--status-size": `${size}px` },
        role: "img",
        "aria-label": label,
        title: label,
    }, graphic);
}

export const isActive = (status) => Boolean(status) && status !== "completed";
