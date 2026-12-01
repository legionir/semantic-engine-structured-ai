"use strict";

/*
|--------------------------------------------------------------------------
| PathForms — every spelling of the place a path argument really names
|--------------------------------------------------------------------------
|
| A policy rule such as "(^|/)\.git(/|$)" is a pattern over text, but a
| file tool writes wherever the kernel takes that text: through "./",
| "a/../", doubled slashes, and symlinks. `g/config` with `g -> .git`
| writes .git/config; `agent/registry/./policy.json` writes the policy.
| Both passed the rules when only the raw text was matched (plan S4).
|
| forms(value, root) returns, in order:
|
|   raw          the argument as given
|   slashed      backslashes turned into forward slashes
|   normalized   "./", "//" and "x/.." removed (posix rules)
|   canonical    the real location after symlinks, relative to the real
|                workspace root when inside it, otherwise absolute
|
| A rule that makes the answer stricter applies when any form matches;
| an allow needs the canonical form (the place that will be written).
|--------------------------------------------------------------------------
*/

const fs = require("fs");
const path = require("path");


function slashes(text) {
    return text.replace(/\\/g, "/");
}


/* realpath of the deepest existing ancestor, the rest appended; a
   dangling symlink is followed by hand, because writing through it
   creates its target */
function realLocation(absolute, depth = 0) {

    /* the kernel's own limit on chained symlinks (ELOOP) is about 40 */
    if (depth > 40) {
        return absolute;
    }

    let existing = absolute;
    const rest = [];

    for (;;) {

        let stat = null;

        try {
            stat = fs.lstatSync(existing);
        } catch {
            stat = null;
        }

        if (stat) {

            if (stat.isSymbolicLink()) {

                try {
                    return path.join(fs.realpathSync.native(existing), ...rest);
                } catch {
                    const target = path.resolve(path.dirname(existing), fs.readlinkSync(existing));
                    return realLocation(path.join(target, ...rest), depth + 1);
                }
            }

            try {
                return path.join(fs.realpathSync.native(existing), ...rest);
            } catch {
                return absolute;
            }
        }

        const parent = path.dirname(existing);

        if (parent === existing) {
            return absolute;
        }

        rest.unshift(path.basename(existing));
        existing = parent;
    }
}


function realRoot(root) {
    try {
        return fs.realpathSync.native(root);
    } catch {
        return path.resolve(root);
    }
}


function insideOrSelf(base, target) {

    const relative = path.relative(base, target);

    return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative))
        ? relative
        : null;
}


function canonical(text, root) {

    if (!root) {
        return null;
    }

    try {

        const absolute = path.resolve(root, text);
        const real = realLocation(absolute);
        const relative = insideOrSelf(realRoot(root), real);

        return slashes(relative === null ? real : (relative || "."));

    } catch {
        return null;
    }
}


function forms(value, root) {

    const raw =
        value === undefined || value === null
            ? ""
            : String(value);

    const slashed = slashes(raw);
    const list = [raw, slashed];

    if (slashed !== "") {
        list.push(path.posix.normalize(slashed));
    }

    const real = slashed === "" ? null : canonical(raw, root);

    if (real !== null) {
        list.push(real);
    }

    return [...new Set(list)];
}


/* the form an allow is judged on: where the write really lands */
function strictest(list) {
    return list[list.length - 1];
}


/*
| Plan S7: where each path argument of a call really lands, for the
| approval prompt. { "<raw>": "<resolved>" } only for paths whose real
| location differs from what the call wrote (symlinks, "./", "..").
*/
function resolvedPaths(args, root) {

    const found = {};
    const visit = (value, key) => {
        if (Array.isArray(value)) return value.forEach(item => visit(item, key));
        if (typeof value !== "string" || !/^(path|paths|source|destination|target|file|files|from|to|dir|directory)$|_path$/i.test(key)) return;
        const real = canonical(value, root);
        if (real !== null && real !== slashes(value)) found[value] = real;
    };

    for (const [key, value] of Object.entries(args && typeof args === "object" ? args : {})) visit(value, key);

    return found;
}


module.exports = {
    forms,
    strictest,
    resolvedPaths,
    _internal: { realLocation, canonical }
};
