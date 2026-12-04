/*
|--------------------------------------------------------------------------
| Files view
|--------------------------------------------------------------------------
|
| The file manager: the header names the project (default when none is
| chosen), its path and size, beside a Switch button that opens a sheet
| of every root; under it the filter, then the folder (breadcrumb, folders
| and files under their own headings, each with its size and when it
| changed; @ puts the path into the message being written and ⋯ opens
| rename, move, copy, extract, copy absolute path and delete). Only the list scrolls; the
| dialog's footer holds New file, New folder, Upload and Refresh. A file opens in its own dialog,
| read first (line numbers, no wrap) with Copy path and Add to message,
| and edited in a plain-text editor with Save (Ctrl/Cmd+S), Revert and
| Download. Files of any type can be uploaded into the current folder
| with the Upload button or by dropping them on the directory pane. The
| root is the default or a registered project's files. An edited
| buffer lives in state.files, so closing the dialog does not lose it.
|--------------------------------------------------------------------------
*/

import { html } from "./dom.js";
import { authenticatedUrl } from "./auth-transport.js";
import { Segmented } from "./form-controls.js";
import { formatBytes, formatStamp, query } from "./operator-api.js";
import { SkeletonLines, SkeletonRows } from "./skeleton-view.js";


export function createFilesState() {

    return {
        projectId: "",
        path: ".",
        listing: null,
        loading: false,
        fileLoading: false,
        error: null,
        filter: "",
        open: null,
        mode: "view",
        notice: "",
        editorKey: 0,
        upload: null,
        dragging: false
    };
}


export function isDirty(files) {
    return Boolean(files.open && files.open.content !== null && files.open.draft !== files.open.content);
}


export function fileEditorTitle(files) {

    return files.open?.name || files.open?.path?.split("/").pop() || "File";
}


export function fileEditorSubtitle(files) {

    const where = files.listing?.root || "";

    return isDirty(files) ? `${where} · unsaved changes` : where;
}


export function downloadUrl(files, filePath, options = {}) {
    return authenticatedUrl(`/api/files/download${query({
        path: filePath,
        projectId: files.projectId || undefined,
        archive: options.archive ? 1 : undefined
    })}`);
}


function crumbs(current) {

    const parts = current === "." ? [] : current.split("/");

    return [{ label: "root", path: "." }, ...parts.map((part, index) => ({
        label: part,
        path: parts.slice(0, index + 1).join("/")
    }))];
}


/* "just now", "5 min ago", "3 h ago", "2 d ago", then the date */
export function timeAgo(ms, now = Date.now()) {

    if (!Number.isFinite(Number(ms)) || Number(ms) <= 0) return "";

    const seconds = Math.max(0, Math.round((now - Number(ms)) / 1000));

    if (seconds < 45) return "just now";
    if (seconds < 3600) return `${Math.round(seconds / 60)} min ago`;
    if (seconds < 86400) return `${Math.round(seconds / 3600)} h ago`;
    if (seconds < 86400 * 14) return `${Math.round(seconds / 86400)} d ago`;

    return new Date(Number(ms)).toLocaleDateString();
}


export function rootName(files, projects) {

    if (!files.projectId) return "default";

    const project = (projects || []).find(item => item.id === files.projectId);

    return project?.name || files.projectId;
}


export function languageOf(filePath) {

    const name = String(filePath || "").split("/").pop();
    const dot = name.lastIndexOf(".");

    return dot > 0 ? name.slice(dot + 1).toUpperCase().slice(0, 6) : "TEXT";
}


/* drawn by CSS (operator.css), so no emoji font is needed */
function iconClass(entry) {

    if (entry.type === "symlink") return entry.target_type === "broken" ? "link broken" : "link";
    if (entry.type === "directory") return "dir";

    return "file";
}


function EntryRow({ entry, files, actions }) {

    const isDir = entry.type === "directory" || entry.target_type === "directory";
    const selected = files.open && files.open.path === entry.path;
    const meta = [isDir ? "" : formatBytes(entry.size), timeAgo(entry.mtime_ms)].filter(Boolean).join(" · ");

    return html`<li class=${`file-entry${selected ? " selected" : ""}${isDir ? " is-dir" : ""}`}>
        <button
            type="button"
            class="file-entry-open"
            title=${entry.path}
            onClick=${() => (isDir ? actions.navigate(entry.path) : actions.openFile(entry.path))}
        >
            <span class="file-tile" aria-hidden="true"><span class=${`file-icon ${iconClass(entry)}`}></span></span>
            <span class="file-text">
                <span class="file-name">${entry.name}</span>
                <span class="file-meta">${meta}</span>
            </span>
            ${isDir ? html`<span class="file-chevron" aria-hidden="true">›</span>` : null}
        </button>
        <span class="file-entry-actions">
            <button type="button" class="ghost file-mention" title="Add @path to the message" aria-label=${`Add ${entry.path} to the message`} onClick=${() => actions.mention(entry.path)}>@</button>
            <button type="button" class="ghost file-more" title="Rename, move, copy, delete…" aria-label=${`More actions for ${entry.name}`} onClick=${() => actions.more(entry)}>⋯</button>
        </span>
    </li>`;
}


/* folders and files under their own headings, the order the server sent */
function EntryGroups({ entries, files, actions }) {

    const isDir = entry => entry.type === "directory" || entry.target_type === "directory";
    const groups = [
        ["Folders", entries.filter(isDir)],
        ["Files", entries.filter(entry => !isDir(entry))]
    ].filter(([, list]) => list.length > 0);

    return groups.map(([title, list]) => html`
        <li class="file-group-head" key=${`h-${title}`} aria-hidden="true"><span>${title}</span><span class="file-group-count">${list.length}</span></li>
        ${list.map(entry => html`<${EntryRow} key=${entry.path} entry=${entry} files=${files} actions=${actions} />`)}
    `);
}


function hasFiles(event) {
    return Array.from(event.dataTransfer?.types || []).includes("Files");
}


/* lowercase names: Preact then binds exactly "dragenter" etc. in every DOM */
function dropHandlers(actions) {

    return {
        ondragenter: event => {
            if (!hasFiles(event)) return;
            event.preventDefault();
            actions.dragging(true);
        },
        ondragover: event => {
            if (!hasFiles(event)) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = "copy";
        },
        ondragleave: event => {
            if (event.currentTarget.contains(event.relatedTarget)) return;
            actions.dragging(false);
        },
        ondrop: event => {
            if (!hasFiles(event)) return;
            event.preventDefault();
            actions.dragging(false);
            actions.upload(Array.from(event.dataTransfer.files || []));
        }
    };
}


function UploadStatus({ upload }) {

    if (!upload) return null;

    const failed = upload.failed.length;
    const text = upload.active
        ? `Uploading ${upload.current || ""} (${upload.done + 1} of ${upload.total})…`
        : `Uploaded ${upload.done - failed} of ${upload.total}${failed ? ` · failed: ${upload.failed.join(", ")}` : ""}`;

    return html`<p class=${`files-upload-status${failed ? " has-failures" : ""}`} role="status" aria-live="polite">${text}</p>`;
}


/* the Files header, beside the title: the root, its path and size, and Switch */
export function FilesHead({ files, projects, actions }) {

    const listing = files.listing;
    const count = listing ? (listing.entries || []).length : null;
    const meta = [
        rootName(files, projects),
        listing?.root,
        count === null ? null : `${count} ${count === 1 ? "entry" : "entries"}`,
        isDirty(files) ? "unsaved changes" : null
    ].filter(Boolean).join(" · ");

    return html`<span class="files-head-meta" title=${meta}>${meta}</span>
        <button
            type="button"
            class="ghost files-root-switch"
            aria-haspopup="dialog"
            title="Switch to another project"
            onClick=${() => actions.chooseRoot()}
        >Switch</button>`;
}


function Browser({ files, actions }) {

    const listing = files.listing;
    const filter = files.filter.trim().toLowerCase();
    const entries = (listing?.entries || []).filter(entry => !filter || entry.name.toLowerCase().includes(filter));

    return html`<section class=${`files-browser${files.dragging ? " drop-target" : ""}`} aria-label="Directory" ...${dropHandlers(actions)}>
        <input
            type="search"
            class="files-filter"
            placeholder="Filter this folder"
            aria-label="Filter this folder"
            value=${files.filter}
            onInput=${event => actions.filter(event.currentTarget.value)}
        />
        ${files.notice ? html`<p class="files-message files-notice" role="status">${files.notice}</p>` : null}
        <div class="files-crumbs-row">
            <nav class="files-crumbs" aria-label="Path">
                ${crumbs(listing?.path || files.path).map(crumb => html`<button type="button" class="files-crumb" key=${crumb.path} onClick=${() => actions.navigate(crumb.path)}>${crumb.label}</button>`)}
            </nav>
            ${files.loading && listing ? html`<span class="muted files-refreshing">Refreshing…</span>` : null}
        </div>
        <${UploadStatus} upload=${files.upload} />
        ${files.dragging ? html`<p class="files-drop-hint" aria-hidden="true">Drop to upload into ${listing?.path === "." || !listing ? "root" : listing.path}</p>` : null}
        ${files.error ? html`<p class="files-error" role="alert">${files.error}</p>` : null}
        ${files.loading && !listing
            ? html`<div class="files-list-loading"><${SkeletonRows} count=${6} compact=${true} label="Loading…" /></div>`
            : html`<ul class="file-list">
                ${listing?.parent !== null && listing?.parent !== undefined
                    ? html`<li class="file-entry"><button type="button" class="file-entry-open" onClick=${() => actions.navigate(listing.parent)}>
                        <span class="file-icon up" aria-hidden="true"></span><span class="file-name">..</span><span class="file-meta"></span>
                    </button></li>`
                    : null}
                <${EntryGroups} entries=${entries} files=${files} actions=${actions} />
                ${listing && entries.length === 0 && !files.loading
                    ? html`<li class="file-list-empty"><p class="empty">${filter ? "Nothing matches the filter." : "This folder is empty."}</p></li>`
                    : null}
            </ul>`}
        ${listing?.truncated ? html`<p class="muted files-truncated">Only the first 5000 entries are shown.</p>` : null}
    </section>`;
}


/* the Files dialog's footer: what makes or brings in a file, and Refresh */
export function FilesFooter({ files, actions }) {

    const busy = Boolean(files.upload?.active);

    return html`<div class="files-toolbar">
        <button type="button" class="ghost" title="New file" onClick=${() => actions.create("file")}>+ File</button>
        <button type="button" class="ghost" title="New folder" onClick=${() => actions.create("directory")}>+ Folder</button>
        <button type="button" class="ghost files-upload-button" title="Upload files into this folder (or drop them here)" disabled=${busy} onClick=${event => event.currentTarget.nextElementSibling?.click()}>⇪ Upload</button>
        <input
            type="file"
            multiple
            hidden
            class="files-upload-input"
            aria-label="Upload files"
            onChange=${event => {
                const picked = Array.from(event.currentTarget.files || []);
                event.currentTarget.value = "";
                actions.upload(picked);
            }}
        />
        <button type="button" class="ghost files-download-zip" title="Download the current folder as a ZIP" aria-label="Download ZIP" onClick=${() => actions.downloadZip()}>⇩ ZIP</button>
        <button type="button" class="ghost files-refresh" title="Refresh" aria-label="Refresh" onClick=${() => actions.refresh()}>↻ Refresh</button>
    </div>`;
}


function onEditorKey(event, actions) {

    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        actions.save();
        return;
    }

    if (event.key === "Tab" && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault();
        const area = event.currentTarget;
        area.setRangeText("\t", area.selectionStart, area.selectionEnd, "end");
        actions.edit(area.value);
    }
}


/* the file read, not edited: line numbers beside it, nothing wraps */
function CodeView({ file }) {

    const text = file.draft ?? "";
    const count = Math.max(1, text.split("\n").length - (text.endsWith("\n") ? 1 : 0));
    const numbers = Array.from({ length: count }, (_, index) => index + 1).join("\n");

    return html`<div class="code-view" role="region" aria-label=${`Contents of ${file.path}`} tabindex="0">
        <pre class="code-gutter" aria-hidden="true">${numbers}</pre>
        <pre class="code-text">${text}</pre>
    </div>`;
}


function Editor({ files, actions }) {

    if (files.fileLoading) {
        return html`<section class="files-editor" aria-label="Editor">
            <${SkeletonLines} rows=${8} label="Loading file…" />
        </section>`;
    }

    const file = files.open;

    if (!file) {
        return html`<section class="files-editor empty-editor"><p class="empty">Select a file to view or edit it.</p></section>`;
    }

    const dirty = isDirty(files);
    const editable = file.content !== null;
    const editing = editable && (files.mode === "edit" || dirty);

    return html`<section class=${`files-editor${editing ? " is-editing" : " is-viewing"}`} aria-label="Editor">
        <div class="files-editor-head">
            <div class="files-editor-title">
                <span class="files-editor-path" title=${file.path}>${dirty ? "● " : ""}${file.path}</span>
                <span class="lang-pill">${languageOf(file.path)}</span>
            </div>
            <div class="files-editor-bar">
                <span class="muted files-editor-meta">${formatBytes(file.size)}${file.mtime_ms ? ` · updated ${timeAgo(file.mtime_ms)}` : ""}</span>
                ${editable ? html`<${Segmented}
                    className="files-mode"
                    label="View or edit"
                    value=${editing ? "edit" : "view"}
                    options=${[{ value: "view", label: "View" }, { value: "edit", label: "Edit" }]}
                    disabled=${dirty}
                    onChange=${mode => actions.mode(mode)}
                />` : null}
            </div>
        </div>
        ${file.error ? html`<p class="files-error" role="alert">${file.error}</p>` : null}
        ${file.message ? html`<p class="files-message">${file.message}</p>` : null}
        ${file.binary ? html`<p class="empty">This is a binary file; it can be downloaded but not edited here.</p>` : null}
        ${file.too_large ? html`<p class="empty">${`This file is larger than ${formatBytes(file.max_bytes)}; download it instead.`}</p>` : null}
        ${editable && !editing ? html`<${CodeView} file=${file} />` : null}
        ${editing ? html`<textarea
            key=${`${file.path}:${files.editorKey}`}
            class="files-textarea"
            spellcheck=${false}
            aria-label=${`Contents of ${file.path}`}
            defaultValue=${file.draft}
            onInput=${event => actions.edit(event.currentTarget.value)}
            onKeyDown=${event => onEditorKey(event, actions)}
        ></textarea>` : null}
    </section>`;
}


export function FileEditorFooter({ files, actions }) {

    const file = files.open;

    if (files.fileLoading || !file) {
        return null;
    }

    const dirty = isDirty(files);
    const editable = file.content !== null;
    const editing = editable && (files.mode === "edit" || dirty);

    if (!editing) {
        return html`
            <button type="button" class="ghost files-copy-path" onClick=${() => actions.copyPath(file.path)}>Copy path</button>
            <button type="button" class="ghost" onClick=${() => actions.reload()}>Reload</button>
            <a class="ghost button" href=${downloadUrl(files, file.path)} download>Download</a>
            <button type="button" class="files-ask" title="Put @path into the message and go back to it" aria-label="Add to message" onClick=${() => actions.mention(file.path, { leave: true })}>@</button>
        `;
    }

    return html`
        <button type="button" class="ghost" disabled=${!dirty || file.saving} onClick=${() => actions.revert()}>Revert</button>
        <button type="button" class="ghost" onClick=${() => actions.reload()}>Reload</button>
        <a class="ghost button" href=${downloadUrl(files, file.path)} download>Download</a>
        <button type="button" disabled=${!dirty || file.saving} onClick=${() => actions.save()}>${file.saving ? "Saving…" : "Save"}</button>
    `;
}


/* the sheet Switch opens: every root as a card, the current one checked */
export function RootSheet({ files, projects, onChoose }) {

    const roots = [
        { id: "", name: "default", detail: "The project used when none is chosen" },
        ...(projects || []).map(project => ({ id: project.id, name: project.name || project.id, detail: project.rootPath || project.id }))
    ];

    return html`<div class="root-sheet" role="radiogroup" aria-label="Projects">
        ${roots.map(root => html`<button
            type="button"
            role="radio"
            key=${root.id || "default"}
            class="root-card"
            aria-checked=${(files.projectId || "") === root.id ? "true" : "false"}
            onClick=${() => onChoose(root.id)}
        >
            <span class="file-tile root" aria-hidden="true"><span class="file-icon dir"></span></span>
            <span class="file-text">
                <span class="root-card-name">${root.name}</span>
                <span class="file-meta">${root.detail}</span>
            </span>
            <span class="root-card-check" aria-hidden="true"></span>
        </button>`)}
    </div>`;
}


export function FileEditorBody({ files, actions }) {

    return html`<${Editor} files=${files} actions=${actions} />`;
}


export function FilesBody({ files, projects, actions }) {

    return html`<div class="files-workspace">
        <${Browser} files=${files} projects=${projects || []} actions=${actions} />
    </div>`;
}
