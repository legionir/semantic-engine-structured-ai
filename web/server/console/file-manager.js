"use strict";

/*
|--------------------------------------------------------------------------
| Console file manager
|--------------------------------------------------------------------------
|
| Browse, read, edit, create, rename (move), copy, delete and extract
| archives (archive-extract.js) for the web console.
| Every path is relative to one root (the workspace, or a registered
| project's root) and goes through WorkspaceBoundary.resolvePathInRoot, so
| `..`, absolute paths and symlinks cannot reach outside it. Deleting or
| renaming a symlink acts on the link, never on what it points to. Saves
| are atomic (temp file + rename) and can be guarded by the mtime the
| editor loaded, so a file changed on disk is not silently overwritten.
|--------------------------------------------------------------------------
*/

const core = require("../../../agent");
const crypto = require("crypto");
const { isUtf8 } = require("node:buffer");
const fs = require("fs");
const path = require("path");

const {
    resolvePathInRoot,
    toRelativeInRoot,
    realpath,
    assertNotSecretStoreOrAncestor,
    projectPath
} = core.WorkspaceBoundary;
const { archiveKind, archiveStem, extractArchive } = require("./archive-extract");
const BestEffort = core.BestEffort;
const publishWindowsDirectory = require("./windows-directory-publish");
const { listedFileRevision, listedDeletionRevision, uploadChecks } = require("./reviewed-file-copy");

function failure(status, message, extra = {}) {
    return Object.assign(new Error(message), { status, ...extra });
}


/* fs error codes become HTTP statuses with an operator-readable message */
function translate(error, relative) {
    if (error.status) return error;
    const name = relative || ".";
    switch (error.code) {
        case "ENOENT": return failure(404, `Not found: ${name}`);
        case "EEXIST": return failure(409, `Already exists: ${name}`);
        case "ENOTEMPTY": return failure(409, `Directory is not empty: ${name}`);
        case "ENOTDIR": return failure(400, `Not a directory: ${name}`);
        case "EISDIR": return failure(400, `Is a directory: ${name}`);
        case "EACCES":
        case "EPERM": return failure(403, `Permission denied: ${name}`);
        case "EXDEV": return failure(400, "Cannot move across file systems.");
        default: break;
    }
    if (/^Path does not exist: /.test(error.message)) return failure(404, `Not found: ${name}`);
    if (/secret store/i.test(error.message)) return failure(403, error.message);
    if (/outside workspace|escapes the workspace|Path is required|Symlink components/.test(error.message)) {
        return failure(400, error.message.replace("workspace", "file manager root"));
    }
    return error;
}

function posix(relative) {
    return relative.split(path.sep).join("/");
}

function looksBinary(buffer, probeBytes = 8192) {
    return buffer.subarray(0, Math.min(buffer.length, probeBytes)).includes(0);
}


class FileManager {

    /* the limits are functions so a changed setting applies to the next request */
    constructor({ root, maxBytes = () => 2 * 1024 * 1024, listMax = () => 5000, probeBytes = () => 8192 } = {}) {
        this.root = realpath(path.resolve(root));
        this.maxBytes = maxBytes;
        this.listMax = listMax;
        this.probeBytes = probeBytes;
    }


    resolve(relative, options = {}) {
        if (relative !== undefined && relative !== null && typeof relative !== "string") {
            throw failure(400, "path must be a string");
        }
        const input = !relative || relative === "/" ? "." : relative.replace(/^\/+/, "");
        if (input.includes("\0")) throw failure(400, "path contains a NUL byte");
        try {
            return resolvePathInRoot(this.root, input, options);
        } catch (error) {
            throw translate(error, input);
        }
    }
    relative(target) {
        return posix(toRelativeInRoot(this.root, target));
    }
    describe(target, stats) {
        const type = stats.isDirectory() ? "directory" : stats.isSymbolicLink() ? "symlink" : stats.isFile() ? "file" : "other";
        return {
            name: path.basename(target),
            path: this.relative(target),
            type,
            size: stats.isFile() ? Number(stats.size) : null,
            mtime_ms: typeof stats.mtimeNs === "bigint" ? Number(stats.mtimeNs / 1_000_000n) : Math.trunc(stats.mtimeMs),
            mode: (Number(stats.mode) & 0o777).toString(8)
        };
    }

    async list(relative, { copyProject = "", deleteProject } = {}) {
        const target = this.resolve(relative, { mustExist: true });
        try {
            const stats = await fs.promises.stat(target);
            if (!stats.isDirectory()) throw failure(400, `Not a directory: ${this.relative(target)}`);
            const entries = [], listMax = this.listMax();
            let seen = 0;
            for await (const { name } of await fs.promises.opendir(target)) {
                if (seen++ >= listMax) break; // One lookahead reports truncation without collecting every name.
                const child = path.join(target, name);
                /* removed while listing: nothing to describe */
                const lstats = await fs.promises.lstat(child, { bigint: Boolean(copyProject) || deleteProject !== undefined, throwIfNoEntry: false });
                if (!lstats) continue;
                const entry = this.describe(child, lstats);
                if (copyProject && lstats.isFile()) entry.revision = listedFileRevision(copyProject, this.root, entry.path, lstats);
                if (deleteProject !== undefined) entry.deletionRevision = listedDeletionRevision(deleteProject, this.root, entry.path, lstats);
                if (lstats.isSymbolicLink()) {
                    entry.target_type = await this.linkTargetType(child);
                }
                entries.push(entry);
            }
            const rank = entry => (entry.type === "directory" || entry.target_type === "directory" ? 0 : 1);
            entries.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
            const here = this.relative(target);
            return {
                root: this.root,
                path: here,
                parent: here === "." ? null : posix(path.dirname(here)),
                truncated: seen > listMax,
                entries
            };
        } catch (error) {
            throw translate(error, relative);
        }
    }

    /* what a link points at, only when that is still inside the root */
    async linkTargetType(link) {
        try {
            const resolved = this.resolve(this.relative(link));
            const stats = await fs.promises.stat(resolved);
            return stats.isDirectory() ? "directory" : "file";
        } catch {
            return "broken";
        }
    }
    async read(relative, { strictUtf8 = false } = {}) {
        const target = this.resolve(relative, { mustExist: true });
        let handle = null;
        try {
            const limit = this.maxBytes();
            handle = await fs.promises.open(target, "r");
            const stats = await handle.stat();
            if (stats.isDirectory()) throw failure(400, `Is a directory: ${this.relative(target)}`);
            const base = { ...this.describe(target, stats), binary: false, too_large: false, content: null };
            if (stats.size > limit) return { ...base, too_large: true, max_bytes: limit };

            const chunks = [];
            let total = 0;
            const probeSize = Math.min(64 * 1024, limit + 1);
            const scratch = Buffer.allocUnsafe(Math.max(1, probeSize));

            while (total <= limit) {
                const { bytesRead } = await handle.read(scratch, 0, Math.min(scratch.length, limit - total + 1), total);
                if (bytesRead === 0) break;
                chunks.push(Buffer.from(scratch.subarray(0, bytesRead)));
                total += bytesRead;
                if (total > limit) {
                    return { ...base, size: total, too_large: true, max_bytes: limit };
                }
            }

            const buffer = Buffer.concat(chunks, total);
            if (looksBinary(buffer, this.probeBytes())) return { ...base, binary: true };
            if (strictUtf8 && !isUtf8(buffer)) return { ...base, unsupported_encoding: true };
            return { ...base, content: buffer.toString("utf8") };
        } catch (error) {
            throw translate(error, relative);
        } finally {
            if (handle) {
                await BestEffort.settle(handle.close());
            }
        }
    }

    async write(relative, content, expectedMtime) {
        if (typeof content !== "string") throw failure(400, "content must be a string");
        const bytes = Buffer.byteLength(content, "utf8");
        if (bytes > this.maxBytes()) {
            throw failure(413, `The file is larger than CONSOLE_FILE_MAX_BYTES (${this.maxBytes()} bytes).`);
        }
        const target = this.resolve(relative, { noFollow: true });
        if (target === this.root) throw failure(400, "Is a directory: .");
        try {
            let mode = 0o644;
            const existing = await fs.promises.lstat(target).catch(error => {
                if (error.code === "ENOENT") return null;
                throw error;
            });
            if (existing) {
                if (existing.isSymbolicLink()) throw failure(400, `Refusing to write to symlink: ${this.relative(target)}`);
                if (existing.isDirectory()) throw failure(400, `Is a directory: ${this.relative(target)}`);
                if (expectedMtime !== undefined && expectedMtime !== null && Math.trunc(existing.mtimeMs) !== Number(expectedMtime)) {
                    throw failure(409, "The file changed on disk since it was opened. Reload it or save again to overwrite.", {
                        current_mtime_ms: Math.trunc(existing.mtimeMs)
                    });
                }
                mode = existing.mode & 0o777;
            } else {
                await fs.promises.mkdir(path.dirname(target), { recursive: true });
            }
            const temp = path.join(path.dirname(target), `.${path.basename(target)}.${crypto.randomBytes(4).toString("hex")}.tmp`);
            let handle = null;
            try {
                handle = await fs.promises.open(temp, "wx", mode);
                await handle.writeFile(content, "utf8");
                await handle.sync();
                await handle.close();
                handle = null;
                await BestEffort.settle(fs.promises.chmod(temp, mode));
                await fs.promises.rename(temp, target);
            } catch (error) {
                if (handle) {
                    await BestEffort.settle(handle.close());
                }
                await BestEffort.settle(fs.promises.rm(temp, { force: true }));
                throw error;
            }
            const stats = await fs.promises.lstat(target);
            return { ...this.describe(target, stats), created: !existing };
        } catch (error) {
            throw translate(error, relative);
        }
    }

    /* All temporary work belongs to this request. Check identity before cleanup. */
    stage(parent) {
        const dir = fs.mkdtempSync(path.join(parent, ".file-stage-"));
        const { ino, dev } = fs.lstatSync(dir);
        const assertOwned = () => {
            const current = fs.lstatSync(projectPath(this.root, this.relative(dir)));
            if (!current.isDirectory() || current.dev !== dev || current.ino !== ino) throw failure(409, "The staging directory changed.");
        };
        return {
            path: path.join(dir, "payload"),
            assertOwned,
            clean: () => {
                try {
                    assertOwned();
                    fs.rmSync(dir, { recursive: true, force: true });
                } catch {
                    return; /* moved, inaccessible or replaced staging: leave it alone */
                }
            }
        };
    }
    async upload(relative, source, { overwrite = false, maxBytes, review } = {}) {
        const limit = Number(maxBytes) > 0 ? Number(maxBytes) : this.maxBytes();
        if (relative != null && typeof relative !== "string") throw failure(400, "path must be a string");
        const input = !relative || relative === "/" ? "." : relative.replace(/^\/+/, "");
        if (input.includes("\0")) throw failure(400, "path contains a NUL byte");
        const resolveTarget = () => projectPath(this.root, input);
        let staging;
        try {
            const target = resolveTarget();
            if (target === this.root) throw failure(400, "Is a directory: .");
            const checks = uploadChecks(this, target, review);
            const existing = checks.current();
            checks.verify(existing);
            if (existing && !existing.isFile()) throw failure(400, `Not a regular file: ${this.relative(target)}`);
            if (existing && !overwrite) throw checks.collision(existing);
            fs.mkdirSync(path.dirname(target), { recursive: true });
            staging = this.stage(path.dirname(resolveTarget()));
            const mode = existing ? Number(existing.mode) & 0o777 : 0o644;
            let size = 0;
            const handle = await fs.promises.open(staging.path, "wx", mode);
            try {
                for await (const chunk of source) {
                    size += chunk.length;
                    if (size > limit) throw failure(413, `The upload is larger than CONSOLE_FILE_UPLOAD_MAX_BYTES (${limit} bytes).`);
                    await handle.writeFile(chunk);
                }
                await handle.sync();
            } finally {
                await handle.close();
            }
            const current = resolveTarget();
            if (current !== target) throw failure(409, "The upload destination changed.");
            staging.assertOwned();
            const staged = projectPath(this.root, this.relative(staging.path));
            const previous = checks.current();
            checks.verify(previous);
            if (previous && !previous.isFile()) throw failure(400, `Not a regular file: ${this.relative(target)}`);
            if (overwrite) fs.renameSync(staged, target);
            else {
                try {
                    fs.linkSync(staged, target);
                } catch (error) {
                    if (error.code === "EEXIST") throw checks.collision(review ? checks.current() : previous);
                    throw error;
                }
            }
            return { ...this.describe(target, fs.lstatSync(target)), created: !previous };
        } catch (error) {
            throw translate(error, relative);
        } finally {
            staging?.clean();
        }
    }
    async create(relative, type, content = "") {
        if (type !== "file" && type !== "directory") throw failure(400, "type must be \"file\" or \"directory\"");
        const target = this.resolve(relative, { noFollow: true });
        if (target === this.root) throw failure(409, "Already exists: .");
        try {
            if (type === "directory") {
                await fs.promises.mkdir(target);
            } else {
                if (typeof content !== "string") throw failure(400, "content must be a string");
                if (Buffer.byteLength(content) > this.maxBytes()) throw failure(413, "content is too large");
                await fs.promises.mkdir(path.dirname(target), { recursive: true });
                await fs.promises.writeFile(target, content, { flag: "wx", mode: 0o644 });
            }
            return this.describe(target, await fs.promises.lstat(target));
        } catch (error) {
            throw translate(error, relative);
        }
    }

    async rename(from, to) {
        const source = this.resolve(from, { noFollow: true, mustExist: true });
        const destination = this.resolve(to, { noFollow: true });
        if (source === this.root || destination === this.root) throw failure(400, "The root itself cannot be renamed.");
        if (destination === source) return this.describe(destination, await fs.promises.lstat(destination));
        if (destination.startsWith(source + path.sep)) throw failure(400, "A directory cannot be moved into itself.");
        try {
            const sourceStats = await fs.promises.lstat(source);
            if (!sourceStats.isSymbolicLink()) {
                assertNotSecretStoreOrAncestor(source, from);
            }
            const exists = await fs.promises.lstat(destination).then(() => true, () => false);
            if (exists) throw failure(409, `Already exists: ${this.relative(destination)}`);
            await fs.promises.mkdir(path.dirname(destination), { recursive: true });
            await fs.promises.rename(source, destination);
            return this.describe(destination, await fs.promises.lstat(destination));
        } catch (error) {
            throw translate(error, from);
        }
    }


    /* a file or a whole folder; links are copied as links, never followed */
    async copy(from, to) {
        const source = this.resolve(from, { noFollow: true, mustExist: true });
        const destination = this.resolve(to, { noFollow: true });
        if (source === this.root) throw failure(400, "The root itself cannot be copied.");
        if (destination === this.root || destination === source) throw failure(409, `Already exists: ${this.relative(destination)}`);
        if (destination.startsWith(source + path.sep)) throw failure(400, "A folder cannot be copied into itself.");
        try {
            const sourceStats = await fs.promises.lstat(source);
            if (!sourceStats.isSymbolicLink()) {
                assertNotSecretStoreOrAncestor(source, from);
            }
            const exists = await fs.promises.lstat(destination).then(() => true, () => false);
            if (exists) throw failure(409, `Already exists: ${this.relative(destination)}`);
            await fs.promises.mkdir(path.dirname(destination), { recursive: true });
            await fs.promises.cp(source, destination, { recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true, preserveTimestamps: true });
            return this.describe(destination, await fs.promises.lstat(destination));
        } catch (error) {
            throw translate(error, from);
        }
    }


    /* a free name beside `target`: "name", then "name-2", "name-3", ... */
    async freeName(directory, name) {
        const dot = name.lastIndexOf(".");
        const [stem, extension] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
        for (let index = 1; index < 1000; index++) {
            const candidate = path.join(directory, index === 1 ? name : `${stem}-${index}${extension}`);
            const taken = await fs.promises.lstat(candidate).then(() => true, () => false);
            if (!taken) return candidate;
        }
        throw failure(409, `Already exists: ${this.relative(path.join(directory, name))}`);
    }


    /*
    | Extracts a .zip / .tar / .tar.gz / .tgz into a new folder beside it
    | (named after it), or a .gz into the file it holds. A failed extraction
    | leaves nothing behind.
    */
    async extract(relative, { maxBytes, maxEntries }) {
        const archive = this.resolve(relative, { mustExist: true });
        const kind = archiveKind(archive);
        if (!kind) throw failure(400, "Only .zip, .tar, .tar.gz, .tgz and .gz archives can be extracted.");
        let staging;
        try {
            const stats = fs.lstatSync(archive);
            if (!stats.isFile()) throw failure(400, `Not a file: ${this.relative(archive)}`);
            const directory = path.dirname(archive);
            staging = this.stage(projectPath(this.root, this.relative(directory)));
            if (kind !== "gz") fs.mkdirSync(staging.path);
            const written = await extractArchive(archive, staging.path, { kind, maxBytes, maxEntries });
            const destination = projectPath(this.root, this.relative(await this.freeName(directory, archiveStem(archive))));
            staging.assertOwned();
            const staged = projectPath(this.root, this.relative(staging.path));
            if (kind === "gz") fs.linkSync(staged, destination);
            else if (process.platform === "win32") {
                await publishWindowsDirectory(staged, destination);
                staging.assertOwned();
                projectPath(this.root, this.relative(destination));
            } else {
                /* Reserve the final name exclusively before publishing the populated tree. */
                fs.mkdirSync(destination);
                const reserved = fs.lstatSync(destination);
                try {
                    fs.renameSync(staged, destination);
                } catch (error) {
                    const same = fs.lstatSync(projectPath(this.root, this.relative(destination)), { throwIfNoEntry: false });
                    if (same?.isDirectory() && same.ino === reserved.ino && same.dev === reserved.dev) {
                        /* Never recursively remove anything in the published namespace. */
                        BestEffort.removeEmptyDirectory(destination);
                    }
                    throw error;
                }
            }
            return { entry: this.describe(destination, fs.lstatSync(destination)), ...written };
        } catch (error) {
            throw translate(error, relative);
        } finally {
            staging?.clean();
        }
    }

    async remove(relative, recursive = false, expected = null) {
        const target = this.resolve(relative, { noFollow: true, mustExist: true });
        if (target === this.root) throw failure(400, "The root itself cannot be deleted.");
        try {
            const stats = await fs.promises.lstat(target, { bigint: expected?.revision !== undefined });
            const entry = this.describe(target, stats);
            if (expected && (entry.mtime_ms !== expected.mtimeMs || entry.type !== expected.type ||
                (expected.revision !== undefined && listedDeletionRevision(expected.projectId, this.root, entry.path, stats) !== expected.revision)))
                throw failure(409, "This item changed since it was listed. Refresh and confirm deletion again.");
            if (!stats.isSymbolicLink()) {
                assertNotSecretStoreOrAncestor(target, relative);
            }
            if (stats.isDirectory()) {
                if (recursive) await fs.promises.rm(target, { recursive: true, maxRetries: 3 });
                else await fs.promises.rmdir(target);
            } else {
                await fs.promises.unlink(target);
            }
            return { path: this.relative(target), type: stats.isDirectory() ? "directory" : "file" };
        } catch (error) {
            throw translate(error, relative);
        }
    }

    /* an existing regular file, for the download route to stream */
    async openForDownload(relative) {
        const target = this.resolve(relative, { mustExist: true });
        try {
            const stats = await fs.promises.stat(target);
            if (!stats.isFile()) throw failure(400, `Not a file: ${this.relative(target)}`);
            return { target, size: stats.size, name: path.basename(target) };
        } catch (error) {
            throw translate(error, relative);
        }
    }

    /* a folder to zip for the download route (archive=1) */
    async openFolderForDownload(relative) {
        const target = this.resolve(relative, { mustExist: true });
        try {
            const stats = await fs.promises.stat(target);
            if (!stats.isDirectory()) throw failure(400, `Not a folder: ${this.relative(target)}`);
            return { target, name: path.basename(target) || "project" };
        } catch (error) {
            throw translate(error, relative);
        }
    }
}


module.exports = {
    FileManager,
    looksBinary,
    translate
};
