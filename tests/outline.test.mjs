import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { buildWorkflowOutline } from "../workflow-runner/src/workflow-outline.mjs";

const flatten = (items) => items.flatMap((item) => [item, ...flatten(item.children)]);
const find = (outline, label) => flatten(outline).find((item) => item.label === label);

const SOURCE = `name: Release
run-name: Release \${{ github.ref_name }}

on:
  push:
    branches: [main]
    paths-ignore:
      - docs/**
  schedule:
    - cron: "0 3 * * 1"
  workflow_dispatch:
    inputs:
      dry_run:
        type: boolean
        description: Skip publishing

permissions:
  contents: write
  id-token: write

env:
  NODE_VERSION: 22

concurrency:
  group: release
  cancel-in-progress: true

jobs:
  build:
    name: Build and test
    runs-on: ubuntu-latest
    strategy:
      matrix:
        os: [ubuntu-latest, macos-latest]
    steps:
      - uses: actions/checkout@v4
      - name: Setup Node
        uses: actions/setup-node@v4
      - run: |

          npm ci
          npm test
      - shell: bash
  publish:
    needs: build
    runs-on: ubuntu-latest
    steps: []
`;

describe("buildWorkflowOutline", () => {
    const { outline, errors, lineCount } = buildWorkflowOutline(SOURCE);

    test("lists top-level sections in source order with their lines", () => {
        assert.deepEqual(outline.map((item) => [item.label, item.kind, item.line]), [
            ["name", "name", 1],
            ["run-name", "name", 2],
            ["on", "triggers", 4],
            ["permissions", "permissions", 17],
            ["env", "env", 21],
            ["jobs", "jobs", 28],
        ]);
        assert.deepEqual(errors, []);
        assert.equal(lineCount, 47);
    });

    test("moves concurrency out of the outline into passed checks", () => {
        const { passes } = buildWorkflowOutline(SOURCE);
        assert.deepEqual(passes.map((item) => [item.label, item.detail, item.kind, item.line, item.endLine]), [
            ["Runs won't overlap", "release", "pass", 24, 26],
        ]);
        assert.deepEqual(buildWorkflowOutline("concurrency: deploy\n").passes[0].detail, "deploy");
    });

    test("summarises scalar values as details", () => {
        assert.equal(outline[0].detail, "Release");
    });

    test("breaks triggers down into events, filters, schedules and inputs", () => {
        const on = outline[2];
        assert.deepEqual(on.children.map((item) => item.label), ["push", "schedule", "workflow_dispatch"]);
        const push = on.children[0];
        assert.deepEqual(push.children.map((item) => [item.label, item.kind, item.detail]), [
            ["branches", "filter", "main"],
            ["paths-ignore", "filter", "docs/**"],
        ]);
        assert.equal(find(outline, "cron: 0 3 * * 1").line, 10);
        const input = find(outline, "dry_run");
        assert.deepEqual([input.kind, input.detail, input.line], ["input", "boolean", 13]);
    });

    test("lists permissions and env keys", () => {
        assert.deepEqual(outline[3].children.map((item) => [item.label, item.detail, item.line]), [
            ["contents", "write", 18],
            ["id-token", "write", 19],
        ]);
        assert.equal(outline[4].children[0].label, "NODE_VERSION");
    });

    test("labels jobs by name and keeps the job id as detail", () => {
        const jobs = outline[5];
        assert.equal(jobs.detail, "2");
        assert.deepEqual(jobs.children.map((job) => [job.label, job.detail, job.line]), [
            ["Build and test", "build", 29],
            ["publish", null, 44],
        ]);
        assert.deepEqual(jobs.children[0].children.map((item) => item.label), ["steps"]);
    });

    test("labels steps from name, uses, run or position", () => {
        const steps = find(outline, "steps");
        assert.equal(steps.detail, "4");
        assert.deepEqual(steps.children.map((step) => [step.label, step.detail, step.kind, step.line]), [
            ["Run actions/checkout@v4", null, "step", 36],
            ["Setup Node", "actions/setup-node@v4", "step", 37],
            ["Run npm ci", null, "step", 39],
            ["Step 4", null, "step", 43],
        ]);
    });

    test("ranges cover the whole block", () => {
        const build = find(outline, "Build and test");
        assert.equal(build.endLine, 43);
        assert.equal(find(outline, "Run npm ci").endLine, 42);
        assert.equal(outline[3].endLine, 19);
    });

    test("supports string and list forms of on", () => {
        assert.deepEqual(buildWorkflowOutline("on: push\n").outline[0].children.map((item) => item.label), ["push"]);
        const { outline: list } = buildWorkflowOutline("on: [push, pull_request]\n");
        assert.deepEqual(list[0].children.map((item) => item.label), ["push", "pull_request"]);
    });

    test("handles empty and non-mapping documents", () => {
        assert.deepEqual(buildWorkflowOutline(""), { outline: [], errors: [], lineCount: 0, risks: [], passes: [] });
        assert.deepEqual(buildWorkflowOutline("- just\n- a list\n").outline, []);
    });

    test("reports YAML errors with line numbers", () => {
        const { errors, outline: partial } = buildWorkflowOutline("name: x\njobs:\n  a: [unclosed\n");
        assert.ok(errors.length > 0);
        assert.equal(typeof errors[0].line, "number");
        assert.equal(partial[0].label, "name");
    });
});

describe("workflow risks", () => {
    const RISKY = `name: Deploy website
on:
  workflow_dispatch:
  pull_request_target:
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: some/action@main
      - uses: pinned/action@0123456789abcdef0123456789abcdef01234567
      - run: echo "\${{ github.event.pull_request.title }}"
      - run: echo "\${{ github.event.inputs.env }} \${{ github.event.pull_request.number }}"
  deploy:
    uses: ./.github/workflows/deploy-fly.yml
    secrets: inherit
`;

    test("flags each risk with its source line", () => {
        const { risks } = buildWorkflowOutline(RISKY, { filePath: ".github/workflows/deploy-website.yml" });
        const byLabel = Object.fromEntries(risks.map((risk) => [risk.label, risk]));
        assert.deepEqual(risks.map((risk) => risk.label), [
            "Untrusted input in script",
            "Default token permissions",
            "Deploys can overlap",
            "Runs fork PRs with secrets",
            "Action not pinned",
            "Shares all secrets",
            "Manual run takes no inputs",
        ]);
        assert.equal(byLabel["Untrusted input in script"].line, 12);
        assert.equal(byLabel["Untrusted input in script"].detail, "github.event.pull_request.title");
        assert.equal(byLabel["Action not pinned"].detail, "some/action@main");
        assert.equal(byLabel["Shares all secrets"].line, 16);
        assert.equal(byLabel["Manual run takes no inputs"].severity, "info");
    });

    test("job keys only appear in the outline when a risk points at them", () => {
        const { outline } = buildWorkflowOutline(RISKY);
        const deploy = find(outline, "deploy");
        assert.deepEqual(deploy.children.map((item) => [item.label, item.detail, item.kind]), [["Shares all secrets", "secrets: inherit", "risk-warning"]]);
    });

    test("stays quiet for a locked-down workflow and when disabled", () => {
        const safe = `name: Deploy
on:
  workflow_dispatch:
    inputs:
      env: { type: string }
permissions:
  contents: read
concurrency: deploy
jobs:
  deploy:
    runs-on: ubuntu-latest
    environment: prod
    steps:
      - uses: actions/checkout@v4
`;
        assert.deepEqual(buildWorkflowOutline(safe).risks, []);
        assert.deepEqual(buildWorkflowOutline(RISKY, { risks: false }).risks, []);
    });
});
