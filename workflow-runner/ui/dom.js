// Tiny DOM helpers. Text is always inserted as text nodes, never as HTML.

/**
 * h("div", { class: "x", "on:click": fn, "prop:value": v, disabled: true }, child, [children], "text")
 */
export function h(tag, props, ...children) {
    const el = document.createElement(tag);
    applyProps(el, props);
    append(el, children);
    return el;
}

function applyProps(el, props) {
    for (const [key, value] of Object.entries(props ?? {})) {
        if (value === undefined || value === null || value === false) continue;
        if (key.startsWith("on:")) {
            el.addEventListener(key.slice(3), value);
        } else if (key.startsWith("prop:")) {
            el[key.slice(5)] = value;
        } else if (key === "class") {
            el.className = Array.isArray(value) ? value.filter(Boolean).join(" ") : value;
        } else if (key === "style" && typeof value === "object") {
            for (const [name, styleValue] of Object.entries(value)) el.style.setProperty(name, styleValue);
        } else if (key === "dataset") {
            Object.assign(el.dataset, value);
        } else {
            el.setAttribute(key, value === true ? "" : String(value));
        }
    }
}

export function append(el, children) {
    for (const child of children.flat(Infinity)) {
        if (child === null || child === undefined || child === false) continue;
        el.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    return el;
}

export function replace(el, ...children) {
    el.replaceChildren();
    return append(el, children);
}

const SVG_NS = "http://www.w3.org/2000/svg";

export function svg(viewBox, paths, { size = 16, className, title } = {}) {
    const root = document.createElementNS(SVG_NS, "svg");
    root.setAttribute("viewBox", viewBox);
    root.setAttribute("width", String(size));
    root.setAttribute("height", String(size));
    root.setAttribute("aria-hidden", title ? "false" : "true");
    if (className) root.setAttribute("class", className);
    if (title) {
        const t = document.createElementNS(SVG_NS, "title");
        t.textContent = title;
        root.append(t);
    }
    for (const spec of paths) {
        const node = document.createElementNS(SVG_NS, spec.tag ?? "path");
        for (const [name, value] of Object.entries(spec)) if (name !== "tag") node.setAttribute(name, value);
        root.append(node);
    }
    return root;
}

export function formatDuration(ms) {
    if (!Number.isFinite(ms) || ms < 0) return "";
    const total = Math.round(ms / 1000);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    if (h) return `${h}h ${m}m ${s}s`;
    if (m) return `${m}m ${s}s`;
    return `${s}s`;
}

export function between(start, end) {
    if (!start) return null;
    const a = Date.parse(start);
    const b = end ? Date.parse(end) : Date.now();
    return Number.isFinite(a) && Number.isFinite(b) ? b - a : null;
}

export function formatBytes(bytes) {
    if (!Number.isFinite(bytes)) return "";
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} kB`;
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function relativeTime(iso) {
    return iso ? h("wa-relative-time", { date: iso, sync: true, title: new Date(iso).toLocaleString() }) : "";
}

export function debounce(fn, wait) {
    let timer;
    return (...args) => {
        clearTimeout(timer);
        timer = setTimeout(() => fn(...args), wait);
    };
}
