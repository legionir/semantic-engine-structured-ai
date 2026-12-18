/*
|--------------------------------------------------------------------------
| Files: move, copy and extract
|--------------------------------------------------------------------------
|
| ⋯ on a row opens its actions: Rename…, Move…, Copy…, for an archive
| (.zip, .tar, .tar.gz, .tgz, .gz) Extract here, Copy absolute path, and
| Delete last. Move and Copy open a folder
| picker: walk into a folder or back up, keep or change the name, then
| Move here / Copy here. Extract unpacks into a new folder beside the
| archive (the server picks a free name and leaves nothing behind when it
| fails).
|
| The Files controller hands in what it owns (the root, the move that
| keeps an open file's path right, the refresh and the error line), so
| this module does not depend on it.
*/

import { apiRequest, query } from "./operator-api.js";
import { copyText } from "./files-extras.js";
import { createSheet } from "../ui/sheet.js";


const ARCHIVE = /\.(zip|tar|tar\.gz|tgz|gz)$/i;


export function isArchive(entry) {

    return entry && entry.type === "file" && ARCHIVE.test(entry.name || "");
}


/* the full path on the server, in the root's own separator (a Windows root gives a Windows path) */
export function absolutePath(root, relative) {

    if (!root) return relative;
    if (!relative || relative === ".") return root;
    const sep = /^[A-Za-z]:\\|^\\\\/.test(root) ? "\\" : "/";
    const base = root.endsWith("/") || root.endsWith("\\") ? root.slice(0, -1) : root;
    return `${base}${sep}${relative.split("/").join(sep)}`;
}


function join(dir, name) {

    return dir === "." || dir === "" ? name : `${dir}/${name}`;
}


function parentOf(dir) {

    const cut = dir.lastIndexOf("/");

    return cut === -1 ? "." : dir.slice(0, cut);
}


function element(tag, className, text) {

    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;

    return node;
}


/*
| The folder picker. Resolves with the destination path (folder + name),
| or null when the operator cancels.
*/
function pickDestination({ entry, verb, startDir, scoped }) {

    return new Promise(resolve => {

        let settled = false;
        let dir = startDir || ".";

        const finish = value => {
            if (settled) return;
            settled = true;
            resolve(value);
        };

        const body = element("form", "transfer-picker");
        const where = element("p", "transfer-where");
        const list = element("ul", "transfer-folders");
        const label = element("label", "transfer-name-label", "Name");
        const name = element("input", "transfer-name modal-prompt-input");
        const error = element("p", "transfer-error");

        name.type = "text";
        name.value = entry.name;
        label.append(name);
        error.hidden = true;
        body.append(where, list, label, error);

        const folderButton = (text, target, className = "") => {
            const item = element("li");
            const button = element("button", `transfer-folder ${className}`.trim(), text);
            button.type = "button";
            button.addEventListener("click", () => void show(target));
            item.append(button);
            return item;
        };

        async function show(target) {

            dir = target;
            where.textContent = `Into: ${dir === "." ? "/ (root)" : `/${dir}`}`;
            list.replaceChildren(element("li", "transfer-loading", "Loading…"));

            const result = await apiRequest(`/api/files${query(scoped({ path: dir }))}`);

            if (dir !== target) return;

            const items = [];
            if (dir !== ".") items.push(folderButton("‹ Up one folder", parentOf(dir), "up"));

            for (const child of result.ok ? result.payload.entries || [] : []) {
                const isDir = child.type === "directory" || child.target_type === "directory";
                /* a folder cannot go into itself */
                if (isDir && child.path !== entry.path) items.push(folderButton(child.name, child.path));
            }

            if (!result.ok) items.push(element("li", "transfer-error", result.error || "The folder could not be read."));
            else if (items.length === (dir !== "." ? 1 : 0)) items.push(element("li", "transfer-empty", "No folders here."));

            list.replaceChildren(...items);
        }

        const submit = () => {
            const value = name.value.trim();
            if (value === "" || value.includes("/") || value === "." || value === "..") {
                error.textContent = "Enter a name (no slashes).";
                error.hidden = false;
                name.focus();
                return;
            }
            const destination = join(dir, value);
            if (destination === entry.path) {
                error.textContent = "That is where it already is; pick another folder or name.";
                error.hidden = false;
                return;
            }
            finish(destination);
            void sheet.close();
        };

        body.addEventListener("submit", event => {
            event.preventDefault();
            submit();
        });

        const foot = element("div", "transfer-foot");
        const cancel = element("button", "ghost", "Cancel");
        cancel.type = "button";
        cancel.addEventListener("click", () => {
            finish(null);
            void sheet.close();
        });
        const go = element("button", "", `${verb} here`);
        go.type = "submit";
        foot.append(cancel, go);
        body.append(foot);

        const sheet = createSheet({
            title: `${verb} ${entry.name}`,
            content: body,
            label: `${verb} ${entry.name}`,
            className: "transfer-sheet",
            onClose: () => finish(null)
        });
        sheet.open();

        void show(dir);
    });
}


/* every action on one entry; the controller's callbacks do the rest */
export function openEntryMenu(entry, { dir, root, scoped, rename, remove, copied, move, refresh, fail, download }) {

    const body = element("div", "entry-menu");

    const action = (text, run, className = "") => {
        const button = element("button", `entry-menu-action ${className}`.trim(), text);
        button.type = "button";
        button.addEventListener("click", async () => {
            // Wait for the menu's history entry to close before the action opens a new dialog.
            await sheet.close();
            void run();
        });
        body.append(button);
    };

    action("Rename…", rename, "rename");

    action("Move…", async () => {
        const to = await pickDestination({ entry, verb: "Move", startDir: dir, scoped });
        if (to) await move(entry, to);
    }, "move");

    action("Copy…", async () => {
        const to = await pickDestination({ entry, verb: "Copy", startDir: dir, scoped });
        if (!to) return;
        const result = await apiRequest("/api/files/copy", { json: scoped({ from: entry.path, to }) });
        if (!result.ok) return fail(result.error);
        await refresh();
    }, "copy");

    if (isArchive(entry)) {
        action("Extract here", async () => {
            const result = await apiRequest("/api/files/extract", { json: scoped({ path: entry.path }) });
            if (!result.ok) return fail(result.error);
            await refresh();
        }, "extract");
    }

    if (entry.type === "directory" && download) {
        action("Download as ZIP", () => download(entry), "download-zip");
    }

    action("Copy absolute path", async () => {
        const full = absolutePath(root, entry.path);
        copied(full, await copyText(full));
    }, "copy-path");

    action(entry.type === "directory" ? "Delete folder" : "Delete file", remove, "danger delete");

    const sheet = createSheet({
        title: entry.name,
        content: body,
        label: entry.path,
        className: "entry-menu-sheet"
    });
    sheet.open();

    return sheet;
}
