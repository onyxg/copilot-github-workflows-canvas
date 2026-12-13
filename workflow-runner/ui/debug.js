// Developer-tools style "Network" dock listing the gh API calls the canvas makes.
// Only metadata is shown: method, endpoint, status, timing, size and errors.

import { api } from "./api.js";
import { formatBytes, h, replace } from "./dom.js";

const toMs = (value) => (typeof value === "number" ? value : Date.parse(value));

const TYPE_FILTERS = [
    ["all", "All"],
    ["json", "JSON"],
    ["text", "Logs"],
    ["write", "Writes"],
    ["failed", "Failed"],
];

export function createDebugPanel(root) {
    const entries = new Map(); // id -> entry
    let recording = true;
    let filterText = "";
    let typeFilter = "all";
    let selectedId = null;
    let loaded = false;
    let rafPending = false;

    const tbody = h("tbody");
    const footer = h("div", { class: "net-footer" });
    const detail = h("aside", { class: "net-detail", hidden: true });
    const empty = h("div", { class: "net-empty" }, "Recording gh activity… Interact with the canvas to see requests.");

    const recordButton = h("button", {
        class: "net-icon-button recording",
        title: "Stop recording",
        "aria-pressed": "true",
        "on:click": () => {
            recording = !recording;
            recordButton.classList.toggle("recording", recording);
            recordButton.setAttribute("aria-pressed", String(recording));
            recordButton.title = recording ? "Stop recording" : "Record network log";
        },
    }, h("span", { class: "record-dot" }));

    const clearButton = h("button", {
        class: "net-icon-button",
        title: "Clear",
        "on:click": async () => {
            entries.clear();
            selectedId = null;
            render();
            await api.post("/api/debug/clear", {}).catch(() => {});
        },
    }, "⊘");

    const filterInput = h("input", {
        class: "net-filter",
        type: "search",
        placeholder: "Filter",
        "aria-label": "Filter requests",
        "on:input": (event) => {
            filterText = event.target.value.trim().toLowerCase();
            render();
        },
    });

    const typeButtons = TYPE_FILTERS.map(([value, label]) => h("button", {
        class: ["net-chip", value === typeFilter && "active"],
        dataset: { value },
        "on:click": () => {
            typeFilter = value;
            for (const button of typeButtons) button.classList.toggle("active", button.dataset.value === value);
            render();
        },
    }, label));

    const closeButton = h("button", { class: "net-icon-button", title: "Close (Ctrl/⌘+Shift+D)", "on:click": () => panel.hide() }, "✕");

    const table = h("table", { class: "net-table" },
        h("colgroup", {},
            h("col", { style: { width: "34%" } }),
            h("col", { style: { width: "64px" } }),
            h("col", { style: { width: "64px" } }),
            h("col", { style: { width: "56px" } }),
            h("col", { style: { width: "16%" } }),
            h("col", { style: { width: "72px" } }),
            h("col", { style: { width: "72px" } }),
            h("col", {}),
        ),
        h("thead", {}, h("tr", {},
            ["Name", "Method", "Status", "Type", "Initiator", "Size", "Time", "Waterfall"].map((label) => h("th", { scope: "col" }, label)),
        )),
        tbody,
    );

    const resizer = h("div", { class: "net-resizer", role: "separator", "aria-orientation": "horizontal", title: "Drag to resize" });

    replace(root,
        resizer,
        h("div", { class: "net-toolbar" },
            h("strong", { class: "net-title" }, "Network"),
            h("span", { class: "net-sep" }),
            recordButton,
            clearButton,
            h("span", { class: "net-sep" }),
            filterInput,
            h("div", { class: "net-chips" }, typeButtons),
            h("span", { class: "net-spacer" }),
            closeButton,
        ),
        h("div", { class: "net-body" },
            h("div", { class: "net-table-wrap" }, table, empty),
            detail,
        ),
        footer,
    );

    initResize(resizer, root);

    function matches(entry) {
        if (typeFilter === "json" && entry.kind !== "json") return false;
        if (typeFilter === "text" && entry.kind !== "text") return false;
        if (typeFilter === "write" && entry.method === "GET") return false;
        if (typeFilter === "failed" && entry.state !== "failed") return false;
        if (!filterText) return true;
        return [entry.path, entry.method, entry.initiator, String(entry.status ?? "")]
            .some((value) => value?.toLowerCase().includes(filterText));
    }

    function shortName(entry) {
        const [path, query] = entry.path.split("?");
        const segments = path.split("/").filter(Boolean);
        const tail = segments.slice(-2).join("/");
        return query ? `${tail}?${query}` : tail;
    }

    function statusText(entry) {
        if (entry.state === "pending") return "(pending)";
        if (entry.status) return String(entry.status);
        return entry.state === "failed" ? "(failed)" : "";
    }

    function scheduleRender() {
        if (rafPending) return;
        rafPending = true;
        requestAnimationFrame(() => {
            rafPending = false;
            render();
        });
    }

    function render() {
        const all = [...entries.values()];
        const visible = all.filter(matches);
        empty.hidden = visible.length > 0;
        empty.textContent = all.length ? "No requests match the current filter." : (recording
            ? "Recording gh activity… Interact with the canvas to see requests."
            : "Recording is paused. Press the record button to capture gh activity.");

        const starts = visible.map((e) => toMs(e.startedAt));
        const minStart = Math.min(...starts);
        const maxEnd = Math.max(...visible.map((e, i) => starts[i] + (e.durationMs ?? Date.now() - starts[i])));
        const span = Math.max(maxEnd - minStart, 1);

        replace(tbody, visible.map((entry, index) => {
            const left = ((starts[index] - minStart) / span) * 100;
            const width = Math.max(((entry.durationMs ?? Date.now() - starts[index]) / span) * 100, 0.5);
            return h("tr", {
                class: [entry.state === "failed" && "failed", entry.state === "pending" && "pending", entry.id === selectedId && "selected"],
                tabindex: "0",
                "on:click": () => select(entry.id),
                "on:keydown": (event) => {
                    if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        select(entry.id);
                    }
                },
            },
            h("td", { class: "net-name", title: entry.url }, shortName(entry)),
            h("td", {}, entry.method),
            h("td", {}, statusText(entry)),
            h("td", {}, entry.kind),
            h("td", { class: "net-muted", title: entry.initiator ?? "" }, entry.initiator ?? "canvas"),
            h("td", { class: "num" }, entry.bytes == null ? "" : formatBytes(entry.bytes)),
            h("td", { class: "num" }, entry.durationMs == null ? "…" : `${entry.durationMs} ms`),
            h("td", { class: "net-waterfall" }, h("span", {
                class: ["bar", entry.state],
                style: { left: `${left}%`, width: `${Math.min(width, 100 - left)}%` },
            })));
        }));

        const bytes = visible.reduce((total, e) => total + (e.bytes ?? 0), 0);
        const failed = visible.filter((e) => e.state === "failed").length;
        const finish = visible.length ? `${Math.round(span)} ms` : "0 ms";
        replace(footer,
            `${visible.length} / ${all.length} requests`,
            h("span", { class: "net-sep" }),
            `${formatBytes(bytes)} received`,
            h("span", { class: "net-sep" }),
            `Finish: ${finish}`,
            failed ? [h("span", { class: "net-sep" }), h("span", { class: "net-failed-count" }, `${failed} failed`)] : null,
        );
        renderDetail();
    }

    function select(id) {
        selectedId = selectedId === id ? null : id;
        render();
    }

    function renderDetail() {
        const entry = selectedId && entries.get(selectedId);
        detail.hidden = !entry;
        if (!entry) return;
        const row = (label, value, cls) => h("div", { class: "net-kv" }, h("dt", {}, label), h("dd", { class: cls }, value ?? "—"));
        replace(detail,
            h("div", { class: "net-detail-head" },
                h("strong", {}, "General"),
                h("button", { class: "net-icon-button", title: "Close details", "on:click": () => select(entry.id) }, "✕"),
            ),
            h("dl", {},
                row("Request URL", entry.url, "mono wrap"),
                row("Request method", entry.method),
                row("Status", statusText(entry), entry.state === "failed" ? "danger" : undefined),
                row("Type", entry.kind),
                row("Initiator", entry.initiator ?? "canvas"),
                row("Started", new Date(toMs(entry.startedAt)).toLocaleTimeString()),
                row("Duration", entry.durationMs == null ? "pending" : `${entry.durationMs} ms`),
                row("Size", entry.bytes == null ? null : formatBytes(entry.bytes)),
            ),
            h("strong", { class: "net-section" }, "Command"),
            h("pre", { class: "net-command" }, entry.command),
            entry.error ? [h("strong", { class: "net-section" }, "Error"), h("pre", { class: "net-error" }, entry.error)] : null,
        );
    }

    function upsert(entry) {
        entries.set(entry.id, entry);
        if (entries.size > 500) entries.delete(entries.keys().next().value);
    }

    const panel = {
        get visible() {
            return !root.hidden;
        },
        async show() {
            root.hidden = false;
            document.body.classList.add("debug-open");
            if (!loaded) {
                loaded = true;
                const { entries: existing } = await api.get("/api/debug").catch(() => ({ entries: [] }));
                for (const entry of existing) upsert(entry);
            }
            render();
            filterInput.focus();
        },
        hide() {
            root.hidden = true;
            document.body.classList.remove("debug-open");
            document.dispatchEvent(new CustomEvent("debug-visibility", { detail: false }));
        },
        toggle() {
            return panel.visible ? panel.hide() : panel.show();
        },
        onEvent(event) {
            if (event.type === "clear") {
                entries.clear();
                selectedId = null;
            } else if (event.type === "add") {
                if (!recording) return;
                upsert(event.entry);
            } else if (event.type === "update") {
                if (!entries.has(event.entry.id)) return;
                upsert(event.entry);
            }
            if (panel.visible) scheduleRender();
        },
        pendingCount() {
            return [...entries.values()].filter((e) => e.state === "pending").length;
        },
    };
    return panel;
}

function initResize(handle, dock) {
    handle.addEventListener("pointerdown", (event) => {
        event.preventDefault();
        handle.setPointerCapture(event.pointerId);
        const startY = event.clientY;
        const startHeight = dock.getBoundingClientRect().height;
        const onMove = (moveEvent) => {
            const max = window.innerHeight - 120;
            const height = Math.min(Math.max(startHeight + (startY - moveEvent.clientY), 140), max);
            document.documentElement.style.setProperty("--debug-height", `${height}px`);
        };
        const onUp = () => {
            handle.removeEventListener("pointermove", onMove);
            handle.removeEventListener("pointerup", onUp);
        };
        handle.addEventListener("pointermove", onMove);
        handle.addEventListener("pointerup", onUp);
    });
}
