"use strict";

const fs = require("fs");
const path = require("path");

const settings = require("../../config");

const PathBoundary = require("./PathBoundary");
const checkpoints = require("../../persistence/FileCheckpointRepository");
const BestEffort = require("../../runtime/BestEffort");
const AtomicFile = require("../../persistence/AtomicFile");


function suffixPrefixOverlap(current, chunk) {

    if (current.length === 0 || chunk.length === 0) {
        return 0;
    }

    const prefix = new Uint32Array(chunk.length);

    for (let index = 1, matched = 0; index < chunk.length; index++) {

        while (matched > 0 && chunk[index] !== chunk[matched]) {
            matched = prefix[matched - 1];
        }

        if (chunk[index] === chunk[matched]) {
            matched++;
        }

        prefix[index] = matched;
    }

    const tail =
        current.subarray(Math.max(0, current.length - chunk.length));

    let matched = 0;

    for (const byte of tail) {

        while (
            matched > 0 &&
            (matched === chunk.length || byte !== chunk[matched])
        ) {
            matched = prefix[matched - 1];
        }

        if (byte === chunk[matched]) {
            matched++;
        }
    }

    return matched;
}


/*
|--------------------------------------------------------------------------
| fs_write
|--------------------------------------------------------------------------
*/

async function fsWrite(args, context) {

    const ctx = PathBoundary.bound(context);


    if (typeof args.content !== "string") {

        throw new Error(
            `content is required and must be a string holding the full text to write. Resend fs_write as one JSON object like {"path": "...", "content": "<file body>"}; omitting content leaves the file unwritten.`
        );
    }

    const target =
        ctx.resolvePath(args.path);
    ctx.assertSafe(target, { rejectSymlinks: true });

    const mode =
        args.mode === "append"
            ? "append"
            : "overwrite";

    if (
        args.create_parents === false &&
        !fs.existsSync(path.dirname(target))
    ) {
        throw new Error(`Parent directory does not exist for ${args.path}.`);
    }

    const existed =
        fs.existsSync(target);

    let contentToAppend = args.content;
    let deduplicatedBytes = 0;

    if (mode === "append" && args.deduplicate === true && Number.isInteger(args.deduplicate_overlap) && args.deduplicate_overlap > 0 && existed) {

        const chunk =
            Buffer.from(args.content, "utf8");

        const handle = await fs.promises.open(target, "r");

        try {
            const stats = await handle.stat();
            const tailLength = Math.min(stats.size, chunk.length);
            const tail = Buffer.alloc(tailLength);

            if (tailLength > 0) {
                await handle.read(tail, 0, tailLength, stats.size - tailLength);
            }

            deduplicatedBytes = suffixPrefixOverlap(tail, chunk);
        if (deduplicatedBytes !== args.deduplicate_overlap) {
            throw new Error(`Expected ${args.deduplicate_overlap} overlapping bytes at EOF, but found ${deduplicatedBytes}. Read the current file tail and retry with the exact overlap.`);
        }
        } finally {
            await handle.close();
        }

        if (deduplicatedBytes > 0) {
            contentToAppend = chunk.subarray(deduplicatedBytes);
        }

        if (contentToAppend.length === 0) {

            const stats =
                await fs.promises.stat(target);

            return {
                path: ctx.relative(target),
                mode,
                created: false,
                checkpoint_id: null,
                bytes_written: 0,
                size_bytes: stats.size,
                deduplicated: true,
                deduplicated_bytes: deduplicatedBytes
            };
        }
    }

    /*
    | Overwriting a file the agent did not write is the operation most
    | likely to destroy work quietly: a model regenerating package.json
    | from memory can drop half of it and the result still reads "ok".
    | The previous content is measured first so the result can say what
    | the write actually did.
    */

    let previous = null;

    if (existed && mode === "overwrite") {

        /* binary or unreadable: the write is still allowed */
        previous =
            await BestEffort.settle(fs.promises.readFile(target, "utf8")) ?? null;
    }

    const checkpoint =
        checkpoints.createCheckpoint(
            args.create_parents === false
                ? [target]
                : checkpoints.withMissingParents(target, ctx),
            ctx,
            `before fs_write ${mode}`
        );

    if (args.create_parents !== false) {
        await fs.promises.mkdir(path.dirname(target), { recursive: true });
    }

    if (mode === "append") {

        await fs.promises.appendFile(
            target,
            contentToAppend
        );

    } else {

        AtomicFile.writeFile(
            target,
            args.content,
            "utf8"
        );
    }

    const stats =
        await fs.promises.stat(target);

    const result = {
        path:
            ctx.relative(target),

        mode,

        created:
            !existed,

        checkpoint_id:
            checkpoint.checkpoint_id,

        bytes_written:
            mode === "append"
                ? Buffer.byteLength(contentToAppend)
                : Buffer.byteLength(args.content, "utf8"),

        size_bytes:
            stats.size,

        ...(deduplicatedBytes > 0
            ? { deduplicated: true, deduplicated_bytes: deduplicatedBytes }
            : {})
    };

    if (previous !== null) {

        const before =
            previous.split("\n");

        const after =
            args.content.split("\n");

        const kept =
            new Set(after);

        result.replaced = {
            previous_bytes:
                Buffer.byteLength(previous, "utf8"),

            previous_lines:
                before.length,

            lines: after.length,

            lines_removed:
                before.filter(
                    line => line.trim() !== "" && !kept.has(line)
                ).length
        };

        const hintAt =
            settings.get("WRITE_EDIT_HINT_BYTES");

        /*
        | Rewriting a large existing file from memory is how a model
        | silently drops half a config. The write still happens, and the
        | result names the tool that would not have risked it.
        */

        if (
            hintAt > 0 &&
            result.replaced.previous_bytes >= hintAt
        ) {

            result.hint =
                `${result.path} already had ${
                    result.replaced.previous_bytes
                } bytes and was replaced wholesale. For a change to part of a file, fs_edit replaces an exact block and fails when the block is not found, which a full rewrite cannot do.`;
        }

        const shrank =
            result.replaced.previous_bytes > 0
                ? 1 - result.bytes_written / result.replaced.previous_bytes
                : 0;

        if (
            shrank >=
            settings.get("WRITE_SHRINK_WARNING")
        ) {

            result.warning =
                `This overwrite removed ${
                    Math.round(shrank * 100)
                }% of ${result.path} (${
                    result.replaced.previous_bytes
                } bytes to ${
                    result.bytes_written
                } bytes). If that was not intended, read the file and write it back complete, or use fs_edit for a targeted change.`;
        }
    }

    return result;
}


/*
|--------------------------------------------------------------------------
| fs_edit
|--------------------------------------------------------------------------
*/

async function fsEdit(args, context) {

    const ctx = PathBoundary.bound(context);


    const target =
        ctx.resolvePath(
            args.path,
            {
                mustExist: true
            }
        );
    ctx.assertSafe(target, { rejectSymlinks: true });

    if (typeof args.old_text !== "string") {

        throw new Error(
            "old_text must be a string."
        );
    }

    if (typeof args.new_text !== "string") {

        throw new Error(
            "new_text must be a string."
        );
    }

    if (args.old_text === "") {

        throw new Error(
            "old_text must not be empty."
        );
    }

    const content =
        await fs.promises.readFile(
            target,
            "utf8"
        );

    const occurrences =
        content.split(args.old_text).length - 1;

    const expected =
        Number.isInteger(args.expected_replacements)
            ? args.expected_replacements
            : 1;

    if (occurrences === 0) {

        throw new Error(
            "old_text was not found in the target file."
        );
    }

    /*
    | An ambiguous match is refused instead of silently editing the
    | first occurrence.
    */

    if (occurrences !== expected) {

        throw new Error(
            `old_text matched ${occurrences} times but expected_replacements is ${expected}. Provide more context or set expected_replacements.`
        );
    }

    const updated =
        content.split(args.old_text)
            .join(args.new_text);

    const checkpoint =
        checkpoints.createCheckpoint(
            [target],
            ctx,
            "before fs_edit"
        );

    AtomicFile.writeFile(target, updated, "utf8");

    return {
        path:
            ctx.relative(target),

        checkpoint_id:
            checkpoint.checkpoint_id,

        replacements:
            occurrences,

        size_bytes:
            Buffer.byteLength(updated, "utf8")
    };
}


async function checkpointUndo(args = {}, context) {

    const ctx = PathBoundary.bound(context);
    return checkpoints.undoCheckpoint(args.checkpoint_id, ctx);
}


module.exports = {
    fs_write: fsWrite,
    fs_edit: fsEdit,
    checkpoint_undo: checkpointUndo
};
