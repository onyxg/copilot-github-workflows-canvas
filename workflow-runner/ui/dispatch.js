// "Run workflow" dialog, modelled on GitHub's workflow_dispatch dropdown.
import { api } from "./api.js";
import { h, replace } from "./dom.js";

export function openDispatchDialog({ repo, workflow, onDispatched, notify }) {
    const body = h("div", { class: "dispatch-body" }, h("wa-spinner"), " Loading workflow inputs…");
    const runButton = h("wa-button", { slot: "footer", variant: "success", disabled: true }, "Run workflow");
    const cancelButton = h("wa-button", { slot: "footer", appearance: "plain", "data-dialog": "close" }, "Cancel");
    const dialog = h("wa-dialog", { label: `Run workflow · ${workflow.name}`, class: "dispatch-dialog" }, body, cancelButton, runButton);
    dialog.addEventListener("wa-after-hide", (event) => {
        if (event.target === dialog) dialog.remove();
    });
    document.body.append(dialog);
    requestAnimationFrame(() => (dialog.open = true));

    let form = null;
    let fields = [];

    async function load(ref) {
        runButton.disabled = true;
        replace(body, h("wa-spinner"), " Loading workflow inputs…");
        try {
            form = await api.get("/api/dispatch-form", { repo, workflow: workflow.id, ref }, "dispatch form");
        } catch (error) {
            replace(body, h("wa-callout", { variant: "danger" }, error.message));
            return;
        }
        render();
    }

    function render() {
        const branchSelect = h("wa-select", { label: "Use workflow from", value: String(form.branches.indexOf(form.ref)), size: "s" },
            form.branches.map((branch, index) => h("wa-option", { value: String(index) }, branch === form.defaultBranch ? `${branch} (default)` : branch)));
        branchSelect.addEventListener("change", () => {
            const ref = form.branches[Number(branchSelect.value)];
            if (ref && ref !== form.ref) load(ref);
        });

        fields = form.inputs.map(inputField);
        const notices = [];
        if (form.message) notices.push(h("wa-callout", { variant: "warning" }, form.message));
        if (!form.canPush) notices.push(h("wa-callout", { variant: "warning" }, "You need write access to this repository to run workflows."));

        replace(body,
            h("p", { class: "muted mono" }, form.workflow.path),
            notices,
            branchSelect,
            fields.map((field) => field.element),
            form.dispatchable && !form.inputs.length ? h("p", { class: "muted" }, "This workflow has no inputs.") : null,
            form.dispatchable ? h("wa-checkbox", { class: "dispatch-confirm", "on:change": updateButton }, `Dispatch on ${form.ref}`) : null,
        );
        updateButton();
    }

    function updateButton() {
        const confirm = body.querySelector(".dispatch-confirm");
        runButton.disabled = !(form?.dispatchable && form.canPush && confirm?.checked);
    }

    runButton.addEventListener("click", async () => {
        const inputs = {};
        for (const field of fields) {
            const value = field.read();
            if (field.required && (value === "" || value === null)) {
                notify(`Input "${field.name}" is required.`, "danger");
                return;
            }
            if (value !== null && value !== "") inputs[field.name] = value;
        }
        runButton.loading = true;
        try {
            const result = await api.post("/api/dispatch", { repo, workflowId: workflow.id, ref: form.ref, inputs }, "run workflow");
            dialog.open = false;
            notify(result.runId ? `Workflow run #${result.runId} started.` : "Workflow run requested. It will appear shortly.", "success");
            onDispatched(result);
        } catch (error) {
            notify(error.message, "danger");
        } finally {
            runButton.loading = false;
        }
    });

    load();
}

function inputField(input) {
    const label = input.name + (input.required ? " *" : "");
    const hint = input.description || undefined;
    let element;
    let read;
    switch (input.type) {
        case "boolean":
            element = h("wa-checkbox", { hint, checked: input.default === true || input.default === "true" }, label);
            read = () => element.checked;
            break;
        case "choice": {
            const options = input.options ?? [];
            const initial = Math.max(options.indexOf(String(input.default ?? "")), input.required ? 0 : -1);
            element = h("wa-select", { label, hint, value: initial >= 0 ? String(initial) : "", "with-clear": !input.required },
                options.map((option, index) => h("wa-option", { value: String(index) }, option)));
            read = () => (element.value === "" || element.value == null ? "" : options[Number(element.value)] ?? "");
            break;
        }
        case "number":
            element = h("wa-number-input", { label, hint, value: input.default ?? "", step: "any" });
            read = () => (element.value === null || element.value === undefined ? "" : String(element.value));
            break;
        default:
            element = h("wa-input", {
                label,
                hint,
                value: input.default ?? "",
                placeholder: input.type === "environment" ? "Environment name" : undefined,
            });
            read = () => element.value ?? "";
    }
    return { name: input.name, required: input.required, element, read };
}
