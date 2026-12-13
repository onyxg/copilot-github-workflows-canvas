# GitHub Workflows canvas for Copilot

A Copilot canvas extension that brings a GitHub Actions-style workflow runner and viewer into the Copilot app side panel.

- Browse workflows and runs with the familiar Actions layout (disabled workflows sort to the bottom).
- Filter runs by event, status, branch and actor.
- Open a run to see jobs, steps and collapsible job logs.
- **Workflow file viewer**: click a workflow's path to view its YAML with syntax highlighting and line numbers, plus a collapsible document outline on the left (triggers, permissions, env, jobs and their steps) that jumps to and highlights each section. Copy the `owner/repo/path` or open the file on GitHub.
- Dispatch `workflow_dispatch` workflows with a form generated from the workflow's inputs.
- **Debug panel** (bug icon in the header, or `Ctrl/⌘+Shift+D`): a DevTools-style network tab listing every `gh api` call the canvas makes, with timing, status, size and the equivalent `gh` command.
- Resizable, collapsible sidebar; layout is remembered.
- Trigger filter (PR, Push, Cron, Manual, Reusable) at the top of the workflow list, read from each workflow's `on:` block; hover a workflow to see its triggers.

Built with vanilla JavaScript and [Web Awesome](https://webawesome.com) (vendored, no CDN or build step). All GitHub access goes through your local, authenticated [GitHub CLI](https://cli.github.com).

## Requirements

- The GitHub Copilot app (or Copilot CLI) with canvas extension support.
- [`gh`](https://cli.github.com) installed and signed in (`gh auth login`).

## Install

In the Copilot app, run **Install extension from gist…** from the command palette, or ask Copilot:

> Install the extension from https://github.com/onyxg/copilot-github-workflows-canvas/tree/main/workflow-runner

To install a specific release, replace `main` with a tag such as `v0.1.0`.

Manual install: copy the `workflow-runner/` folder to `~/.copilot/extensions/workflow-runner/` (user scope) or `.github/extensions/workflow-runner/` in a repository (project scope), then reload extensions.

## Usage

Open the **GitHub Workflows** canvas from the canvas picker, or ask Copilot to "open the GitHub Workflows canvas". It defaults to the session's repository; use the `owner / repo ▾` switcher in the header to search your repositories (listed via `gh api user/repos`, cached in `sessionStorage` and refreshed on each page load).

Agent actions: `get_view`, `show_workflow`, `show_run`, `refresh` and `get_debug_log` (see `workflow-runner/extension.json`).

## Privacy and security

- The canvas server binds to `127.0.0.1` only and requires a per-instance random token.
- The debug log keeps request metadata only (method, endpoint, status, timing, size). Request/response bodies, workflow inputs, logs and credentials are never stored, and token-like strings are redacted.
- Preferences (recent repositories, sidebar layout) are stored locally in `~/.copilot/extensions/workflow-runner/artifacts/prefs.json` and never leave your machine.
- Dispatching a workflow requires an explicit confirmation in the form.

## Development

```bash
npm test        # unit + server tests (uses a fake gh, no network)
npm run check   # syntax check
```

No dependencies are installed; Node 22+ is enough. Tests can also run in Docker:

```bash
docker run --rm -v "$PWD":/x -w /x node:22-alpine npm test
```

Layout:

| Path | Purpose |
|---|---|
| `workflow-runner/extension.json` | Canvas manifest (lazy activation) |
| `workflow-runner/extension.mjs` | Canvas wiring and agent actions |
| `workflow-runner/src/` | Loopback server, `gh` wrapper, GitHub Actions calls, prefs |
| `workflow-runner/ui/` | Vanilla JS UI |
| `workflow-runner/vendor/` | Web Awesome and `yaml` (with their licences) |
| `tests/` | `node:test` suites and a fake `gh` |

## Third-party licences

- [Web Awesome](https://webawesome.com) — MIT, see `workflow-runner/vendor/webawesome/LICENSE.md`.
- [yaml](https://github.com/eemeli/yaml) — ISC, see `workflow-runner/vendor/yaml/LICENSE`.

## Licence

MIT © onyxg
