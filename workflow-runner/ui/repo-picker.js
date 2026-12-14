// GitHub-style "owner / repo ▾" breadcrumb with a "Switch repository" popover.
// The repository list comes from `gh api user/repos` and is cached in sessionStorage;
// the cache is refetched on every page load so a reload always shows fresh data.
import { api } from "./api.js";
import { h, replace, svg } from "./dom.js";

const CACHE_KEY = "workflow-runner.repos";
const REPO_PATTERN = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/;
const MAX_RESULTS = 50;

const REPO_ICON = "M2 2.5A2.5 2.5 0 0 1 4.5 0h8.75a.75.75 0 0 1 .75.75v12.5a.75.75 0 0 1-.75.75h-2.5a.75.75 0 0 1 0-1.5h1.75v-2h-8a1 1 0 0 0-.714 1.7.75.75 0 1 1-1.072 1.05A2.495 2.495 0 0 1 2 11.5Zm10.5-1h-8a1 1 0 0 0-1 1v6.708A2.486 2.486 0 0 1 4.5 9h8ZM5 12.25a.25.25 0 0 1 .25-.25h3.5a.25.25 0 0 1 .25.25v3.25a.25.25 0 0 1-.4.2l-1.45-1.087a.249.249 0 0 0-.3 0L5.4 15.7a.25.25 0 0 1-.4-.2Z";
const LOCK_ICON = "M4 4a4 4 0 0 1 8 0v2h.25c.966 0 1.75.784 1.75 1.75v5.5A1.75 1.75 0 0 1 12.25 15h-8.5A1.75 1.75 0 0 1 2 13.25v-5.5C2 6.784 2.784 6 3.75 6H4Zm8.25 3.5h-8.5a.25.25 0 0 0-.25.25v5.5c0 .138.112.25.25.25h8.5a.25.25 0 0 0 .25-.25v-5.5a.25.25 0 0 0-.25-.25ZM10.5 6V4a2.5 2.5 0 1 0-5 0v2Z";
const CHECK_ICON = "M13.78 4.22a.75.75 0 0 1 0 1.06l-7.25 7.25a.75.75 0 0 1-1.06 0L2.22 9.28a.751.751 0 0 1 .018-1.042.751.751 0 0 1 1.042-.018L6 10.94l6.72-6.72a.75.75 0 0 1 1.06 0Z";
const SEARCH_ICON = "M10.68 11.74a6 6 0 0 1-7.922-8.982 6 6 0 0 1 8.982 7.922l3.04 3.04a.749.749 0 0 1-.326 1.275.749.749 0 0 1-.734-.215ZM11.5 7a4.499 4.499 0 1 0-8.997 0A4.499 4.499 0 0 0 11.5 7Z";

const icon = (d, size = 16) => svg("0 0 16 16", [{ d, fill: "currentColor" }], { size });

function readCache() {
    try {
        const repos = JSON.parse(sessionStorage.getItem(CACHE_KEY) ?? "null");
        return Array.isArray(repos) ? repos : null;
    } catch {
        return null;
    }
}

function writeCache(repos) {
    try {
        sessionStorage.setItem(CACHE_KEY, JSON.stringify(repos));
    } catch {
        // Storage full or disabled: the in-memory list still works.
    }
}

/**
 * @param {{ onChoose: (fullName: string) => void, getRecent: () => string[], notify: (msg: string, variant?: string) => void }} options
 */
export function createRepoPicker({ onChoose, getRecent, notify }) {
    let current = null;
    let repos = readCache();
    let pending = null;

    const owner = h("span", { class: "repo-owner" });
    const trigger = h("button", { id: "repo-picker-trigger", class: "repo-trigger", type: "button", "aria-haspopup": "dialog" },
        h("span", { class: "repo-name" }, "Select repository"),
        svg("0 0 16 16", [{ d: "m4.427 7.427 3.396 3.396a.25.25 0 0 0 .354 0l3.396-3.396A.25.25 0 0 0 11.396 7H4.604a.25.25 0 0 0-.177.427Z", fill: "currentColor" }], { size: 16 }));
    const element = h("span", { class: "repo-crumb" }, owner, trigger);

    const input = h("wa-input", { class: "repo-search", placeholder: "Search repositories", "aria-label": "Search repositories", "with-clear": true },
        h("span", { slot: "start", class: "repo-search-icon" }, icon(SEARCH_ICON)));
    const list = h("div", { class: "repo-menu", role: "listbox", "aria-label": "Repositories" });
    const popover = h("wa-popover", { for: trigger.id, placement: "bottom-start", "without-arrow": true, distance: 4, class: "repo-popover" },
        h("div", { class: "repo-popover-title" }, "Switch repository"),
        input,
        list);

    const choose = (fullName) => {
        const value = (fullName ?? "").trim();
        if (!REPO_PATTERN.test(value)) {
            notify("Enter a repository as owner/name.", "warning");
            return;
        }
        popover.open = false;
        if (value !== current) onChoose(value);
    };

    const label = (fullName) => {
        const [repoOwner, name] = fullName.split("/");
        return current && repoOwner === current.split("/")[0] ? name : fullName;
    };

    const paint = () => {
        const needle = (input.value ?? "").trim().toLowerCase();
        const known = new Map((repos ?? []).map((repo) => [repo.fullName, repo]));
        const ordered = [current, ...getRecent(), ...known.keys()].filter(Boolean);
        const names = [...new Set(ordered)].filter((name) => name.toLowerCase().includes(needle)).slice(0, MAX_RESULTS);
        const items = names.map((name) => {
            const selected = name === current;
            return h("button", {
                class: ["repo-item", selected && "selected"], type: "button", role: "option",
                "aria-selected": String(selected), title: name, "on:click": () => choose(name),
            },
            h("span", { class: "repo-check" }, selected ? icon(CHECK_ICON) : null),
            h("span", { class: "repo-item-icon" }, icon(known.get(name)?.private ? LOCK_ICON : REPO_ICON)),
            h("span", { class: "repo-item-name" }, label(name)));
        });
        replace(list,
            items,
            !repos && pending ? h("p", { class: "muted small repo-menu-note" }, "Loading your repositories…") : null,
            !items.length && (repos || !pending) ? h("p", { class: "muted small repo-menu-note" },
                REPO_PATTERN.test(needle) ? `Press Enter to open ${needle}` : "No matching repositories.") : null,
        );
    };

    async function load({ fresh = false } = {}) {
        if (!fresh && repos) return repos;
        pending ??= api.get("/api/repos", {}, fresh ? "repo cache refresh" : "repo picker")
            .then((result) => {
                repos = result.repos;
                writeCache(repos);
                return repos;
            })
            .catch((error) => {
                if (!repos) notify(`Could not list repositories: ${error.message}`, "danger");
                return repos ?? [];
            })
            .finally(() => {
                pending = null;
                if (popover.open) paint();
            });
        return pending;
    }

    input.addEventListener("input", paint);
    input.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
            const first = list.querySelector(".repo-item");
            const typed = (input.value ?? "").trim();
            choose(REPO_PATTERN.test(typed) || !first ? typed : first.title);
        } else if (event.key === "ArrowDown") {
            event.preventDefault();
            list.querySelector(".repo-item")?.focus();
        }
    });
    list.addEventListener("keydown", (event) => {
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        event.preventDefault();
        const items = [...list.querySelectorAll(".repo-item")];
        const index = items.indexOf(document.activeElement);
        const next = event.key === "ArrowDown" ? items[index + 1] : items[index - 1];
        (next ?? (event.key === "ArrowUp" ? input : null))?.focus();
    });
    popover.addEventListener("wa-show", (event) => {
        if (event.target !== popover) return;
        input.value = "";
        paint();
        load();
    });
    popover.addEventListener("wa-after-show", (event) => event.target === popover && input.focus());

    return {
        element,
        popover,
        /** Refetch the list in the background; called once per page load. */
        refresh: () => load({ fresh: true }),
        open: () => (popover.open = true),
        setRepo(fullName) {
            current = fullName;
            const [repoOwner, name] = fullName.split("/");
            replace(owner, repoOwner, h("span", { class: "repo-sep", "aria-hidden": "true" }, "/"));
            replace(trigger.querySelector(".repo-name"), name);
            trigger.title = `Switch repository (${fullName})`;
        },
    };
}
