// Draggable, collapsible border between the workflow sidebar and the main pane.
// Width and collapsed state persist in the extension's user prefs (loopback ports
// change between reloads, so localStorage would not survive).

import { api } from "./api.js";
import { debounce, h } from "./dom.js";

export const SIDEBAR_MIN = 180;
export const SIDEBAR_MAX = 480;
const MAIN_MIN = 360;
const COLLAPSE_THRESHOLD = SIDEBAR_MIN - 60;
const DRAG_SLOP = 3;
const KEY_STEP = 16;

export function createSplitter(layout) {
    let width = 240;
    let collapsed = false;
    let drag = null;
    let lastDownOnHandle = false;

    const handle = h("button", { class: "splitter-handle", type: "button" });
    const splitter = h("div", {
        class: "splitter",
        role: "separator",
        tabindex: "0",
        "aria-orientation": "vertical",
        "aria-valuemin": String(SIDEBAR_MIN),
        "aria-valuemax": String(SIDEBAR_MAX),
        title: "Drag to resize · click the handle to collapse",
    }, handle);

    const maxWidth = () => Math.max(SIDEBAR_MIN, Math.min(SIDEBAR_MAX, layout.clientWidth - MAIN_MIN));
    const clamp = (value) => Math.round(Math.min(maxWidth(), Math.max(SIDEBAR_MIN, value)));
    const save = debounce(() => {
        api.post("/api/layout", { sidebarWidth: width, sidebarCollapsed: collapsed }, "layout").catch(() => {});
    }, 300);

    function apply() {
        const shown = collapsed ? 0 : clamp(width);
        layout.style.setProperty("--sidebar-width", `${shown}px`);
        layout.classList.toggle("sidebar-collapsed", collapsed);
        splitter.setAttribute("aria-valuenow", String(shown));
        const label = collapsed ? "Expand sidebar" : "Collapse sidebar";
        handle.setAttribute("aria-label", label);
        handle.title = label;
    }

    function setCollapsed(value) {
        collapsed = value;
        apply();
        save();
    }

    // Pointer capture retargets the synthesised click to the splitter, so pointer
    // toggles are resolved in pointerup; this listener only serves keyboard activation.
    handle.addEventListener("click", (event) => {
        if (event.detail === 0) setCollapsed(!collapsed);
    });

    splitter.addEventListener("pointerdown", (event) => {
        if (event.button !== 0) return;
        // Stops the browser starting a text selection and stealing the drag.
        event.preventDefault();
        lastDownOnHandle = handle.contains(event.target);
        drag = { startX: event.clientX, startWidth: collapsed ? 0 : clamp(width), moved: false, onHandle: lastDownOnHandle };
        document.body.classList.add("resizing-sidebar");
        window.getSelection()?.removeAllRanges();
        splitter.setPointerCapture(event.pointerId);
    });

    splitter.addEventListener("pointermove", (event) => {
        if (!drag) return;
        const dx = event.clientX - drag.startX;
        if (!drag.moved && Math.abs(dx) < DRAG_SLOP) return;
        drag.moved = true;
        const next = drag.startWidth + dx;
        if (next < COLLAPSE_THRESHOLD) {
            collapsed = true;
        } else {
            collapsed = false;
            width = clamp(next);
        }
        apply();
    });

    const endDrag = (toggle) => {
        if (!drag) return;
        document.body.classList.remove("resizing-sidebar");
        if (drag.moved) save();
        else if (toggle && drag.onHandle) setCollapsed(!collapsed);
        drag = null;
    };
    splitter.addEventListener("pointerup", () => endDrag(true));
    splitter.addEventListener("pointercancel", () => endDrag(false));
    splitter.addEventListener("lostpointercapture", () => endDrag(false));

    splitter.addEventListener("keydown", (event) => {
        if (event.target !== splitter) return;
        if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
            event.preventDefault();
            const delta = event.key === "ArrowLeft" ? -KEY_STEP : KEY_STEP;
            if (collapsed && delta > 0) collapsed = false;
            else width = clamp(width + delta);
            apply();
            save();
        } else if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            setCollapsed(!collapsed);
        }
    });

    // Double-click resets to the default width.
    splitter.addEventListener("dblclick", () => {
        if (lastDownOnHandle) return;
        width = 240;
        setCollapsed(false);
    });

    window.addEventListener("resize", apply);

    return {
        element: splitter,
        restore(prefs) {
            if (prefs && Number.isFinite(prefs.sidebarWidth)) width = prefs.sidebarWidth;
            collapsed = prefs?.sidebarCollapsed === true;
            apply();
        },
    };
}
