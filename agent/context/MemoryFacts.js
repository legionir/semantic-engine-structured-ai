"use strict";

function parseArguments(call) {

    return JSON.parse(call?.function?.arguments || "{}");
}


function addPath(target, value) {

    const values = Array.isArray(value) ? value : [value];

    for (const candidate of values) {
        if (typeof candidate !== "string") continue;
        const clean = candidate.trim().replace(/\\/g, "/").replace(/^\.\//, "");
        if (clean && clean.length <= 512) target.add(clean);
    }
}


function pathsFromArguments(args) {

    const paths = new Set();

    for (const key of ["path", "file", "file_path", "target", "from", "to", "source", "destination", "paths", "files"]) {
        addPath(paths, args[key]);
    }

    const patch = typeof args.patch === "string" ? args.patch : typeof args.content === "string" ? args.content : "";
    for (const match of patch.matchAll(/^\*\*\* (?:Update|Add|Delete) File:\s*(.+)$/gm)) {
        addPath(paths, match[1]);
    }

    return [...paths];
}


function decisionsFromCall(name, args) {

    if (!/^plan_(?:set|update|create)/.test(name)) {
        return [];
    }

    const updates = Array.isArray(args.updates) ? args.updates : [];
    const nested = updates.map(update => {
        if (!update || typeof update !== "object") return null;
        const fields = [
            update.id ? `step=${update.id}` : null,
            update.title || null,
            update.status ? `status=${update.status}` : null,
            update.evidence || update.decision || update.reason || null
        ].filter(Boolean);
        return fields.length ? `Plan decision: ${fields.join("; ")}` : null;
    }).filter(Boolean);

    const fields = [
        args.step_id ? `step=${args.step_id}` : null,
        args.title || args.objective || null,
        args.status ? `status=${args.status}` : null,
        args.decision || args.evidence || args.reason || args.note || null
    ].filter(Boolean);
    const direct = fields.length ? [`Plan decision: ${fields.join("; ")}`] : [];
    return [...new Set([...direct, ...nested])];
}


function extractFacts(messages, exchanges) {

    const files = new Set();
    const decisions = new Set();

    for (const exchange of exchanges) {
        const assistant = messages[exchange.start];

        for (const call of assistant?.tool_calls || []) {
            const name = call?.function?.name || "";
            const args = parseArguments(call);

            if (/^(?:fs_write|fs_edit|fs_delete|fs_move|fs_copy|apply_patch|git_add)$/.test(name)) {
                for (const file of pathsFromArguments(args)) files.add(file);
            }

            for (const decision of decisionsFromCall(name, args)) decisions.add(decision);
        }
    }

    return {
        files: [...files].slice(-100),
        decisions: [...decisions].slice(-100)
    };
}


function buildMaterial(messages, exchanges) {

    return exchanges.map(exchange => {
        const lines = [];

        for (let index = exchange.start; index <= exchange.end; index++) {
            const message = messages[index];

            if (message.role === "assistant") {
                for (const call of message.tool_calls || []) {
                    const name = call?.function?.name || "unknown_tool";
                    const args = parseArguments(call);
                    const paths = pathsFromArguments(args);
                    lines.push(`called: ${name}${paths.length ? ` | paths: ${paths.join(", ")}` : ""}`);

                    lines.push(...decisionsFromCall(name, args));
                }
                continue;
            }

            lines.push(`result: ${message.content}`);
        }

        return lines.join("\n");
    }).join("\n");
}


module.exports = { extractFacts, buildMaterial };
