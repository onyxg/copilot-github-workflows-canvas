// User-global preferences: recently used repositories and UI layout.
// Stored under $COPILOT_HOME/extensions/workflow-runner/artifacts/prefs.json.

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const MAX_RECENT = 10;
export const SIDEBAR_MIN = 180;
export const SIDEBAR_MAX = 480;
const DEFAULT_LAYOUT = { sidebarWidth: 240, sidebarCollapsed: false };

function prefsPath() {
    const home = process.env.COPILOT_HOME || join(homedir(), ".copilot");
    return join(home, "extensions", "workflow-runner", "artifacts", "prefs.json");
}

export async function readPrefs() {
    try {
        const data = JSON.parse(await readFile(prefsPath(), "utf8"));
        return {
            recentRepos: Array.isArray(data.recentRepos) ? data.recentRepos.filter((r) => typeof r === "string") : [],
            layout: normalizeLayout(data.layout),
        };
    } catch {
        return { recentRepos: [], layout: { ...DEFAULT_LAYOUT } };
    }
}

export function normalizeLayout(layout) {
    const width = Number(layout?.sidebarWidth);
    return {
        sidebarWidth: Number.isFinite(width) ? Math.round(Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, width))) : DEFAULT_LAYOUT.sidebarWidth,
        sidebarCollapsed: layout?.sidebarCollapsed === true,
    };
}

async function writePrefs(prefs) {
    const file = prefsPath();
    await mkdir(dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    await writeFile(temp, JSON.stringify(prefs, null, 2));
    await rename(temp, file);
    return prefs;
}

export async function saveLayout(layout) {
    const prefs = await readPrefs();
    prefs.layout = normalizeLayout({ ...prefs.layout, ...layout });
    return writePrefs(prefs);
}

export async function rememberRepo(repo) {
    const prefs = await readPrefs();
    prefs.recentRepos = [repo, ...prefs.recentRepos.filter((r) => r.toLowerCase() !== repo.toLowerCase())].slice(0, MAX_RECENT);
    return writePrefs(prefs);
}
