"use strict";

const fs = require("fs");

const PathBoundary = require("./PathBoundary");
const { withTextLines } = require("./BoundedRead");
const settings = require("../../config");


/*
|--------------------------------------------------------------------------
| fs_read
|--------------------------------------------------------------------------
*/

async function fsRead(args, context) {

    const ctx = PathBoundary.bound(context);


    const target =
        ctx.resolvePath(args.path);

    /* R44: a not-yet-created file is normal while scaffolding;
       exists:false keeps the run moving instead of a repeated failure. */
    if (!fs.existsSync(target)) {
        return { exists: false, path: ctx.relative(target) };
    }

    return withTextLines(target, settings.get("BINARY_PROBE_BYTES"), async ({ stats, binary, lines }) => {
        const relative = ctx.relative(target);
        if (binary) return { path: relative, binary, size_bytes: stats.size, content: null,
            note: "Binary file. Read it with a terminal command if inspection is required." };

        let total = 0;
        const tail = Number.isInteger(args.tail) ? Math.max(0, args.tail) : null;
        let start = tail === null && Number.isInteger(args.offset) ? Math.max(0, args.offset) : 0;
        const limit = Number.isInteger(args.limit) ? Math.max(0, args.limit) : Infinity;
        const selected = [];
        for await (const line of lines()) {
            if (tail === null && total >= start && total < start + limit) selected.push(line);
            total++;
        }
        if (tail !== null) {
            start = Math.max(0, total - tail);
            if (start < total) {
                let index = 0;
                for await (const line of lines()) if (index++ >= start) selected.push(line);
            }
        }
        const end = tail === null ? Math.min(total, start + limit) : total;
        return { path: relative, binary: false, size_bytes: stats.size, total_lines: total,
            start_line: start, end_line: end, partial: start !== 0 || end !== total, content: selected.join("\n") };
    });
}


/*
|--------------------------------------------------------------------------
| fs_read_many
|--------------------------------------------------------------------------
*/

async function fsReadMany(args, context) {

    const paths =
        Array.isArray(args.paths)
            ? args.paths
            : [];

    if (paths.length === 0) {

        throw new Error(
            "paths must contain at least one file."
        );
    }

    if (paths.length > 32) throw new Error("At most 32 files may be read at once.");
    const files = [];
    for (const item of paths) {
        try {
            const result = await fsRead({ path: item, offset: args.offset, limit: args.limit }, context);
            files.push({ ...result, success: true });
        } catch (error) {
            files.push({ path: item, success: false, error: error.message });
        }
    }

    return {
        requested:
            paths.length,

        succeeded:
            files.filter(
                file => file.success
            ).length,

        files
    };
}


module.exports = {
    fs_read: fsRead,
    fs_read_many: fsReadMany
};
