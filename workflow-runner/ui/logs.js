// Render a GitHub Actions job log: strip timestamps, collapse ##[group] blocks and
// highlight error/warning/notice/command lines.
import { h } from "./dom.js";

const TIMESTAMP = /^\uFEFF?\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z ?/;
const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g;
const MARKER = /^##\[(group|endgroup|error|warning|notice|command|debug|section)\]/;

function line(number, text, kind) {
    return h("div", { class: ["log-line", kind && `log-${kind}`] },
        h("span", { class: "log-num", "aria-hidden": "true" }, String(number)),
        h("span", { class: "log-text" }, text),
    );
}

export function renderLog(text, filter = "") {
    const root = document.createDocumentFragment();
    const needle = filter.trim().toLowerCase();
    let container = root;
    let group = null;
    let number = 0;
    let matches = 0;
    for (const raw of text.split(/\r?\n/)) {
        number += 1;
        const clean = raw.replace(TIMESTAMP, "").replace(ANSI, "");
        const marker = MARKER.exec(clean);
        const kind = marker?.[1];
        const body = marker ? clean.slice(marker[0].length) : clean;
        if (kind === "group") {
            group = h("details", { class: "log-group" }, h("summary", {}, line(number, body || "Group", "group")));
            root.append(group);
            container = group;
            continue;
        }
        if (kind === "endgroup") {
            group = null;
            container = root;
            continue;
        }
        if (needle && !body.toLowerCase().includes(needle)) continue;
        matches += 1;
        if (needle && group) group.open = true;
        container.append(line(number, body, kind === "section" ? null : kind));
    }
    if (needle) {
        for (const details of root.querySelectorAll?.("details") ?? []) {
            if (details.children.length <= 1) details.remove();
        }
    }
    return { fragment: root, matches };
}
