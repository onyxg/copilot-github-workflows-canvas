// Extract `workflow_dispatch` input definitions from a workflow file.

import { parse } from "../vendor/yaml/index.js";

const SUPPORTED_TYPES = new Set(["string", "boolean", "choice", "number", "environment"]);

function dispatchTrigger(on) {
    if (on === "workflow_dispatch") return { enabled: true, config: null };
    if (Array.isArray(on)) return { enabled: on.includes("workflow_dispatch"), config: null };
    if (on && typeof on === "object" && Object.prototype.hasOwnProperty.call(on, "workflow_dispatch")) {
        return { enabled: true, config: on.workflow_dispatch };
    }
    return { enabled: false, config: null };
}

function stringOrNull(value) {
    if (value === undefined || value === null) return null;
    return typeof value === "string" ? value : String(value);
}

/**
 * @param {string} source workflow YAML
 * @returns {{ dispatchable: boolean, inputs: Array<{ name: string, type: string, description: string|null, required: boolean, default: string|boolean|null, options: string[] }> }}
 */
export function parseDispatchInputs(source) {
    let doc;
    try {
        // Default YAML 1.2 core schema keeps the `on` key as a string.
        doc = parse(source, { maxAliasCount: 50 });
    } catch (error) {
        throw new Error(`Could not parse workflow file: ${error.message}`);
    }
    const { enabled, config } = dispatchTrigger(doc?.on ?? doc?.true);
    if (!enabled) return { dispatchable: false, inputs: [] };

    const rawInputs = config && typeof config === "object" && config.inputs && typeof config.inputs === "object" ? config.inputs : {};
    const inputs = Object.entries(rawInputs).map(([name, definition]) => {
        const def = definition && typeof definition === "object" ? definition : {};
        const type = SUPPORTED_TYPES.has(def.type) ? def.type : "string";
        const options = Array.isArray(def.options) ? def.options.map((option) => String(option)) : [];
        let defaultValue = def.default ?? null;
        if (type === "boolean") {
            defaultValue = defaultValue === true || defaultValue === "true";
        } else {
            defaultValue = stringOrNull(defaultValue);
        }
        return {
            name,
            type,
            description: stringOrNull(def.description),
            required: def.required === true || def.required === "true",
            default: defaultValue,
            options,
        };
    });
    return { dispatchable: true, inputs };
}

/**
 * List the events that trigger a workflow (the keys of its `on:` block).
 * @param {string} source workflow YAML
 * @returns {string[]}
 */
export function parseTriggers(source) {
    let doc;
    try {
        doc = parse(source, { maxAliasCount: 50 });
    } catch {
        return [];
    }
    const on = doc?.on ?? doc?.true;
    if (typeof on === "string") return [on];
    if (Array.isArray(on)) return on.filter((event) => typeof event === "string");
    if (on && typeof on === "object") return Object.keys(on);
    return [];
}
