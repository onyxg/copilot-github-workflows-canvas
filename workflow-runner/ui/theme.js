// Follow the host app theme: pick Web Awesome light/dark and mirror tone changes.

function resolveDark() {
    const root = document.documentElement;
    const sources = [root, document.body].filter(Boolean);
    for (const el of sources) {
        const tone = el.getAttribute("data-theme-tone");
        if (tone === "dark" || tone === "light") return tone === "dark";
    }
    for (const el of sources) {
        const mode = el.getAttribute("data-color-mode");
        if (mode === "dark" || mode === "light") return mode === "dark";
    }
    return matchMedia("(prefers-color-scheme: dark)").matches;
}

function apply() {
    const dark = resolveDark();
    const root = document.documentElement;
    root.classList.toggle("wa-dark", dark);
    root.classList.toggle("wa-light", !dark);
    const hosted = root.hasAttribute("data-theme-source") || document.body?.hasAttribute("data-theme-source");
    root.classList.toggle("host-themed", Boolean(hosted));
}

export function syncTheme() {
    apply();
    const options = { attributes: true, attributeFilter: ["data-theme-tone", "data-color-mode", "data-theme-source"] };
    const observer = new MutationObserver(apply);
    observer.observe(document.documentElement, options);
    if (document.body) observer.observe(document.body, options);
    matchMedia("(prefers-color-scheme: dark)").addEventListener("change", apply);
}
