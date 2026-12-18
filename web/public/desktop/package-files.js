import { inspectInput, MAX_BUNDLE, PackageFormatError } from "../shared/portable-package.mjs";

export const packageFilesApp = Object.freeze({ id: "built-in:package-files", title: "Package Files", preferredHeight: 620 });

function add(parent, tag, text) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    parent.append(node);
    return node;
}

export function packageFilesPane(parent) {
    const view = add(parent, "section");
    view.className = "os-package-files";
    add(view, "p", "Back up a local static app or text widget, or recover a manifest from a backup. Nothing is uploaded, installed, or published.");
    const label = add(view, "label", "Choose a JSON file");
    const input = add(label, "input");
    input.type = "file";
    input.accept = ".json,application/json";
    input.setAttribute("aria-label", "Package JSON file");
    const status = add(view, "p", "No file selected.");
    status.setAttribute("role", "status");
    const preview = add(view, "section");
    preview.setAttribute("aria-label", "Package file review");
    preview.hidden = true;
    const heading = add(preview, "h3");
    const summary = add(preview, "p");
    const text = add(preview, "pre");
    add(preview, "p", "Review the text before sharing. This copies it verbatim, including any private text you entered.");
    const prepare = add(preview, "button");
    prepare.type = "button";
    const save = add(preview, "a");
    save.hidden = true;
    const verification = add(preview, "details");
    add(verification, "summary", "Checksum (SHA-256)");
    const digest = add(verification, "p");
    let generation = 0;
    let result;
    let url;

    function clear() {
        generation++;
        result = null;
        if (url) URL.revokeObjectURL(url);
        url = null;
        save.removeAttribute("href");
        save.removeAttribute("download");
        save.hidden = true;
        prepare.hidden = false;
        preview.hidden = true;
        verification.open = false;
        heading.textContent = summary.textContent = text.textContent = digest.textContent = "";
    }

    input.onchange = async () => {
        clear();
        const file = input.files?.[0];
        if (!file) { status.textContent = "No file selected."; return; }
        if (!file.name.toLowerCase().endsWith(".json") || !file.size || file.size > MAX_BUNDLE) {
            status.textContent = "Choose a nonempty JSON file at most 32 KiB plus its checksum header.";
            return;
        }
        if (!globalThis.crypto?.subtle) {
            status.textContent = "Package Files needs HTTPS or localhost to verify checksums. Nothing was uploaded.";
            return;
        }
        const selected = generation;
        status.textContent = "Checking the selected file…";
        try {
            const bytes = await file.arrayBuffer();
            if (bytes.byteLength !== file.size || bytes.byteLength > MAX_BUNDLE) throw new Error("The file changed while it was read.");
            const raw = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
            const checked = await inspectInput(raw);
            if (selected !== generation) return;
            result = checked;
            const data = checked.definition;
            heading.textContent = data.name;
            summary.textContent = `${data.type === "widget" ? "Text widget" : "Text card app"} · ${data.id} · v${data.version}` +
                (data.type === "widget" ? ` · ${data.section}, order ${data.order}` : "");
            text.textContent = data.body;
            digest.textContent = checked.sha256;
            prepare.textContent = checked.direction === "export" ? "Prepare backup file" : "Prepare restored manifest";
            preview.hidden = false;
            status.textContent = checked.direction === "export" ? "Review the backup before saving a copy." : "Checksum verified. Review the manifest before saving a copy.";
        } catch (error) {
            if (selected !== generation) return;
            status.textContent = error instanceof PackageFormatError ? error.message :
                "The file could not be verified. Check its format and checksum. No copy was created.";
        }
    };

    prepare.onclick = () => {
        if (!result || url) return;
        const body = JSON.stringify(result.output, null, 2) + "\n";
        url = URL.createObjectURL(new Blob([body], { type: "application/json;charset=utf-8" }));
        save.href = url;
        save.download = result.filename;
        save.textContent = result.direction === "export" ? "Save backup file" : "Save restored manifest";
        save.hidden = false;
        prepare.hidden = true;
        status.textContent = "Copy ready to save on this device. Nothing was installed or uploaded.";
        save.focus();
    };

    return { hide() { clear(); input.value = ""; status.textContent = "No file selected."; }, dispose: clear };
}
