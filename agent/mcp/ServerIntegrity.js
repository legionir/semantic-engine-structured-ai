"use strict";

/*
|--------------------------------------------------------------------------
| ServerIntegrity — run only the MCP server code that was approved
|--------------------------------------------------------------------------
|
| mcp_build writes a server into the workspace and needs approval; calling
| its tools afterwards (mcp_call) does not. Without a pin, an edit to the
| server's files after that one approval (through a file tool or a
| sandboxed command) would run on the host at the next start, unseen
| (plan S6). So the definition mcp_build registers carries a SHA-256 of
| every file in the server's folder, and the stdio transport refuses to
| start a server whose files no longer match. `mcp_build {action:
| "reload"}` (approval again) re-pins the edited files.
|--------------------------------------------------------------------------
*/

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");


const LIMITS = Object.freeze({ files: 200, bytes: 8 * 1024 * 1024 });


function filesOf(dir) {

    const found = [];
    const walk = current => {
        for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
            const full = path.join(current, entry.name);
            if (entry.isDirectory()) walk(full);
            else if (entry.isFile()) found.push(full);
            else throw new Error("MCP server integrity requires regular files and directories");
            if (found.length > LIMITS.files) throw new Error(`more than ${LIMITS.files} files in ${dir}`);
        }
    };

    if (!fs.lstatSync(dir).isDirectory()) throw new Error("MCP server directory is not a real directory");
    walk(dir);

    return found.sort();
}


/* { "<relative path>": "<sha256>" } for every file under dir */
function pin(dir) {

    const pinned = {};
    let total = 0;

    for (const file of filesOf(dir)) {

        const bytes = fs.readFileSync(file);

        total += bytes.length;

        if (total > LIMITS.bytes) throw new Error(`the server folder ${dir} is larger than ${LIMITS.bytes} bytes`);

        pinned[path.relative(dir, file).split(path.sep).join("/")] = crypto.createHash("sha256").update(bytes).digest("hex");
    }

    return { dir, files: pinned };
}


/* null when the folder still matches its pin, else what changed */
function mismatch(integrity) {

    if (!integrity || typeof integrity !== "object" || typeof integrity.dir !== "string" || !integrity.files) {
        return null;
    }

    let current;

    try {
        current = pin(integrity.dir).files;
    } catch (error) {
        return error.message;
    }

    const changed = [];

    for (const name of new Set([...Object.keys(integrity.files), ...Object.keys(current)])) {
        if (integrity.files[name] !== current[name]) changed.push(name);
    }

    return changed.length ? `changed since approval: ${changed.slice(0, 5).join(", ")}${changed.length > 5 ? ", …" : ""}` : null;
}


function normalize(value) {

    if (!value || typeof value !== "object" || typeof value.dir !== "string" || !path.isAbsolute(value.dir) ||
        !value.files || typeof value.files !== "object" || Array.isArray(value.files)) {
        return null;
    }
    const files = Object.entries(value.files);
    if (files.length === 0 || files.length > LIMITS.files || files.some(([name, hash]) =>
        name.split("/").some(part => !part || part === "." || part === ".." || part.includes("\\")) ||
        typeof hash !== "string" || !/^[a-f0-9]{64}$/.test(hash))) return null;
    return { dir: value.dir, files: Object.fromEntries(files) };
}


module.exports = { pin, mismatch, normalize, LIMITS };
