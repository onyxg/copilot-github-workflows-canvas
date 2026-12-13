// Workflow file viewer: syntax-highlighted YAML with line numbers and a clickable document outline.
import { api } from "./api.js";
import { h, replace, svg } from "./dom.js";
import { registerCodeGrammar } from "/wa/components/code-highlighter/grammars.js";
// The vendored build ships grammars as hashed chunks rather than assets/grammars/*.js, so register YAML directly.
import yamlGrammar from "/wa/chunks/yaml.QMQLCXC7.js";

registerCodeGrammar("yaml", yamlGrammar);

export const LINE_HEIGHT = 20;
const CODE_PADDING = 8;

const KIND_ICONS = {
    triggers: [{ d: "M9.5 1.5 3 9h4.5L6.5 14.5 13 7H8.5z", fill: "none", stroke: "currentColor", "stroke-width": "1.3", "stroke-linejoin": "round" }],
    trigger: [{ tag: "circle", cx: "8", cy: "8", r: "2.5", fill: "currentColor" }],
    jobs: [{ d: "M2.5 3.5h11v9h-11zM2.5 6.5h11", fill: "none", stroke: "currentColor", "stroke-width": "1.3" }],
    job: [{ tag: "rect", x: "3", y: "3", width: "10", height: "10", rx: "2", fill: "none", stroke: "currentColor", "stroke-width": "1.3" }],
    step: [{ d: "M5 4l4 4-4 4", fill: "none", stroke: "currentColor", "stroke-width": "1.5", "stroke-linecap": "round", "stroke-linejoin": "round" }],
    permissions: [{ d: "M4.5 7V5a3.5 3.5 0 0 1 7 0v2M3.5 7h9v6.5h-9z", fill: "none", stroke: "currentColor", "stroke-width": "1.3" }],
    env: [{ d: "M5 3.5 2 8l3 4.5M11 3.5 14 8l-3 4.5", fill: "none", stroke: "currentColor", "stroke-width": "1.3", "stroke-linecap": "round" }],
    risks: [{ d: "M8 1.5 2.5 3.5v4c0 3.5 2.4 5.9 5.5 7 3.1-1.1 5.5-3.5 5.5-7v-4z", fill: "none", stroke: "currentColor", "stroke-width": "1.3", "stroke-linejoin": "round" }],
    "risk-danger": [{ d: "M8 2 1.5 13.5h13zM8 6.5v3.5M8 11.75v.5", fill: "none", stroke: "currentColor", "stroke-width": "1.3", "stroke-linejoin": "round", "stroke-linecap": "round" }],
    "risk-warning": [{ d: "M8 2 1.5 13.5h13zM8 6.5v3.5M8 11.75v.5", fill: "none", stroke: "currentColor", "stroke-width": "1.3", "stroke-linejoin": "round", "stroke-linecap": "round" }],
    passes: [{ tag: "circle", cx: "8", cy: "8", r: "6", fill: "none", stroke: "currentColor", "stroke-width": "1.3" }, { d: "M5.25 8.25 7.25 10.25 10.75 6", fill: "none", stroke: "currentColor", "stroke-width": "1.4", "stroke-linecap": "round", "stroke-linejoin": "round" }],
    pass: [{ d: "M3 8.5 6.5 12 13 4.5", fill: "none", stroke: "currentColor", "stroke-width": "1.6", "stroke-linecap": "round", "stroke-linejoin": "round" }],
    "risk-info": [{ tag: "circle", cx: "8", cy: "8", r: "6", fill: "none", stroke: "currentColor", "stroke-width": "1.3" }, { d: "M8 7.25v4M8 4.75v.5", fill: "none", stroke: "currentColor", "stroke-width": "1.4", "stroke-linecap": "round" }],
};

/** Turn lint findings into an outline group so they share the tree's click-to-highlight behaviour. */
function riskGroup(risks) {
    if (!risks?.length) return [];
    const children = risks.map((risk) => ({ ...risk, kind: `risk-${risk.severity}`, title: risk.message, children: [] }));
    return [{ label: "Risks", detail: `${risks.length}`, kind: "risks", line: children[0].line, endLine: children[0].endLine, children }];
}
const DEFAULT_ICON = [{ d: "M3 5h10M3 8h10M3 11h6", fill: "none", stroke: "currentColor", "stroke-width": "1.3", "stroke-linecap": "round" }];

export const copyIcon = () => svg("0 0 16 16", [
    { d: "M5.5 5.5h7v8h-7z", fill: "none", stroke: "currentColor", "stroke-width": "1.3", "stroke-linejoin": "round" },
    { d: "M3.5 10.5v-8h7", fill: "none", stroke: "currentColor", "stroke-width": "1.3", "stroke-linejoin": "round" },
]);
export const externalIcon = () => svg("0 0 16 16", [
    { d: "M9 2.5h4.5V7M13.5 2.5 7.5 8.5M11.5 9.5v4h-9v-9h4", fill: "none", stroke: "currentColor", "stroke-width": "1.3", "stroke-linecap": "round", "stroke-linejoin": "round" },
]);

/** Copy text to the clipboard, falling back to execCommand for iframes without clipboard permission. */
export async function copyText(text) {
    try {
        await navigator.clipboard.writeText(text);
        return true;
    } catch {
        const area = h("textarea", { style: "position:fixed;opacity:0" });
        area.value = text;
        document.body.append(area);
        area.select();
        const ok = document.execCommand("copy");
        area.remove();
        return ok;
    }
}

// Outline starts open; the choice is remembered until the page reloads.
let outlineOpen = true;

function outlinePanelIcon() {
    return svg("0 0 16 16", [{ d: "M1.75 1h12.5c.966 0 1.75.784 1.75 1.75v10.5A1.75 1.75 0 0 1 14.25 15H1.75A1.75 1.75 0 0 1 0 13.25V2.75C0 1.784.784 1 1.75 1ZM1.5 2.75v10.5c0 .138.112.25.25.25H5v-11H1.75a.25.25 0 0 0-.25.25ZM6.5 13.5h7.75a.25.25 0 0 0 .25-.25V2.75a.25.25 0 0 0-.25-.25H6.5Z" }]);
}

// Every workflow and config lives under .github/, so show the shorter path.
export function shortPath(filePath) {
    return filePath.replace(/^\.github\/(workflows\/)?/, "");
}

export function openWorkflowFile({ repo, workflow, filePath = workflow.path, notify }) {
    const repoPath = `${repo}/${filePath}`;
    const blobUrl = `https://github.com/${repo}/blob/HEAD/${filePath}`;
    const body = h("div", { class: "fv-body" }, h("div", { class: "fv-loading" }, h("wa-spinner"), " Loading workflow file…"));
    const label = h("div", { slot: "label", class: "fv-title" },
        h("span", { class: "mono", title: filePath }, shortPath(filePath)),
        h("wa-button", { size: "s", appearance: "plain", title: "Copy repository path", "on:click": async () => {
            notify?.((await copyText(repoPath)) ? `Copied ${repoPath}` : "Copy failed", "neutral");
        } }, copyIcon()),
        h("wa-button", { size: "s", appearance: "plain", href: blobUrl, target: "_blank", rel: "noreferrer", title: "View on GitHub" }, externalIcon()),
    );
    const dialog = h("wa-dialog", { class: "file-dialog" }, label, body);
    dialog.addEventListener("wa-after-hide", (event) => {
        if (event.target === dialog) dialog.remove();
    });
    document.body.append(dialog);
    requestAnimationFrame(() => (dialog.open = true));

    api.get("/api/workflow-file", { repo, workflow: workflow.id }, "workflow file")
        .then((file) => render(file))
        .catch((error) => replace(body, h("wa-callout", { variant: "danger" }, error.message)));

    function render(file) {
        const lines = file.source.split("\n");
        if (lines.length > 1 && lines.at(-1) === "") lines.pop();
        const band = h("div", { class: "fv-band", hidden: true });
        const gutter = h("div", { class: "fv-gutter", "aria-hidden": "true" },
            lines.map((_, index) => h("div", { "data-line": index + 1 }, String(index + 1))));
        const code = h("wa-code-highlighter", { language: "yaml", "without-copy": true, "without-dedent": true });
        code.code = file.source;
        const scroller = h("div", { class: "fv-code", tabindex: "-1" },
            h("div", { class: "fv-lines" }, band, gutter, code));

        gutter.addEventListener("click", (event) => {
            const line = Number(event.target.closest("[data-line]")?.dataset.line);
            if (line) highlight(line, line, { scroll: false });
        });

        let activeItem = null;
        function highlight(line, endLine, { scroll = true } = {}) {
            band.hidden = false;
            band.style.top = `${CODE_PADDING + (line - 1) * LINE_HEIGHT}px`;
            band.style.height = `${(endLine - line + 1) * LINE_HEIGHT}px`;
            if (scroll) {
                scroller.scrollTo({ top: Math.max(0, (line - 1) * LINE_HEIGHT - LINE_HEIGHT * 2), behavior: "smooth" });
            }
        }

        const passed = file.passes?.length
            ? [{ label: "Passed", detail: `${file.passes.length}`, kind: "passes", line: file.passes[0].line, endLine: file.passes[0].endLine, children: file.passes }]
            : [];
        const nodes = [...riskGroup(file.risks), ...passed, ...file.outline];
        const outline = nodes.length
            ? h("ul", { class: "fv-tree", role: "tree" }, nodes.map((node) => outlineNode(node, 0)))
            : h("p", { class: "muted small fv-empty" }, "No outline available.");

        function outlineNode(node, depth) {
            const row = h("button", {
                class: "fv-item",
                type: "button",
                style: `padding-inline-start:${8 + depth * 14}px`,
                title: `${node.title ? `${node.title}\n` : ""}Line ${node.line}${node.endLine > node.line ? `–${node.endLine}` : ""}`,
                "on:click": () => {
                    activeItem?.classList.remove("active");
                    row.classList.add("active");
                    activeItem = row;
                    highlight(node.line, node.endLine);
                },
            },
            svg("0 0 16 16", KIND_ICONS[node.kind] ?? DEFAULT_ICON, { size: 14, className: `fv-icon kind-${node.kind}` }),
            h("span", { class: "fv-label" }, node.label),
            node.detail ? h("span", { class: "fv-detail muted mono" }, node.detail) : null);
            return h("li", { role: "treeitem" }, row,
                node.children.length ? h("ul", { role: "group" }, node.children.map((child) => outlineNode(child, depth + 1))) : null);
        }

        const errors = file.errors.length
            ? h("wa-callout", { variant: "warning", class: "fv-errors" },
                `YAML ${file.errors.length === 1 ? "problem" : "problems"}: `,
                file.errors.map((error) => (error.line ? `line ${error.line}: ${error.message}` : error.message)).join("; "))
            : null;

        const toggle = h("button", { class: "icon-btn fv-outline-toggle", type: "button", "on:click": () => setOutlineOpen(!outlineOpen) }, outlinePanelIcon());
        const aside = h("aside", { class: "fv-outline" },
            h("div", { class: "fv-outline-head" },
                toggle,
                h("span", { class: "fv-outline-title" }, "Outline"),
                h("span", { class: "muted small fv-outline-count" }, `${lines.length} lines`)),
            h("div", { class: "fv-outline-content" }, errors, outline));
        function setOutlineOpen(open) {
            outlineOpen = open;
            body.classList.toggle("outline-collapsed", !open);
            const label = open ? "Collapse outline" : "Expand outline";
            toggle.title = label;
            toggle.setAttribute("aria-label", label);
            toggle.setAttribute("aria-expanded", String(open));
        }
        setOutlineOpen(outlineOpen);
        replace(body, aside, h("div", { class: "fv-main" }, scroller));
    }
}
