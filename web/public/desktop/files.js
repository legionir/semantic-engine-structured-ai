import { OS } from "./sdk.js";
import { fileDownload, isListedFileStale } from "./file-download.js";
import { IMAGE_LIMIT, imagePreview } from "./image.js";
import { AUDIO_LIMIT, audioPreview } from "./audio.js";
import { VIDEO_LIMIT, videoPreview } from "./video.js";

const entriesPerPage = 120;
const audioType = { tag: "audio", name: "Audio", limit: AUDIO_LIMIT, label: "PCM WAV", fetch: audioPreview, fileHint: "small, uncompressed 8-bit or 16-bit PCM WAV files" };
const videoType = { tag: "video", name: "Video", limit: VIDEO_LIMIT, label: "VP8 WebM", fetch: videoPreview, fileHint: "small, video-only VP8 WebM files" };

function create(parent, tag, text) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    parent.append(node);
    return node;
}

export function projectFiles(parent, projectId, { standalone = false } = {}) {
    const storage = OS.storage.project(projectId);
    const details = create(parent, standalone ? "section" : "details");
    details.className = "os-project-files";
    if (standalone) details.setAttribute("aria-label", "Project files");
    else create(details, "summary", "Files preview");
    const status = create(details, "p", standalone ? "" : "Open to browse files for this project.");
    status.setAttribute("role", "status");
    const fullFiles = create(details, "a", "Open this folder in Console Files");
    fullFiles.target = "_blank";
    fullFiles.rel = "noopener";
    fullFiles.hidden = true;
    const filter = create(details, "input");
    filter.type = "search";
    filter.maxLength = 100;
    filter.setAttribute("aria-label", "Filter current folder");
    filter.placeholder = "Filter folder";
    const search = create(details, "button", "Search folder by name");
    search.type = "button";
    search.className = "os-folder-name-search";
    search.hidden = true;
    const up = create(details, "button", "Parent folder");
    up.type = "button";
    const retry = create(details, "button", "Retry folder");
    retry.type = "button";
    retry.hidden = true;
    const navigation = create(details, "div");
    navigation.className = "os-file-pages";
    navigation.hidden = true;
    const previous = create(navigation, "button", "Previous page");
    const next = create(navigation, "button", "Next page");
    previous.type = next.type = "button";
    const preview = create(details, "div");
    preview.className = "os-file-content";
    preview.hidden = true;
    preview.tabIndex = -1;
    preview.setAttribute("role", "region");
    preview.setAttribute("aria-label", "File preview");
    const previewName = standalone ? create(preview, "h3") : null;
    const body = create(preview, "div");
    const downloads = create(preview, "div");
    downloads.className = "os-file-download";
    const entries = create(details, "ul");
    if (standalone) preview.before(entries);
    let current = null;
    let originalListing = null;
    let searchTerm = null;
    let searching = false;
    let requestedFolder = ".";
    let page = 0;
    let operation = 0;
    let lookup;
    let disposed = false;
    let activeMedia;
    function clearMedia() {
        if (!activeMedia) return;
        const { player, url } = activeMedia;
        activeMedia = null;
        player.pause();
        player.removeAttribute("src");
        player.load();
        URL.revokeObjectURL(url);
    }
    function resetPreview() {
        operation++;
        lookup?.abort();
        searching = false;
        search.disabled = false;
        clearMedia();
        preview.hidden = true;
        body.replaceChildren();
        downloads.replaceChildren();
    }

    function draw(focusFirst = false) {
        entries.replaceChildren();
        up.textContent = "Parent folder";
        up.disabled = !current?.parent;
        filter.disabled = !current;
        search.hidden = !originalListing?.truncated || !filter.value.trim();
        search.disabled = false;
        if (standalone) { filter.hidden = !current; up.hidden = !current; }
        navigation.hidden = true;
        if (!current) return;
        const term = filter.value.trim().normalize("NFC").toLowerCase();
        const usable = current.entries.filter(row => typeof row?.name === "string" && typeof row.path === "string" &&
            (row.type === "directory" || row.type === "file") && row.name.normalize("NFC").toLowerCase().includes(term));
        const start = page * entriesPerPage;
        const end = Math.min(start + entriesPerPage, usable.length);
        for (const row of usable.slice(start, end)) {
            const li = create(entries, "li");
            const button = create(li, "button", row.type === "directory" ? `${row.name}/` : row.name);
            button.type = "button";
            button.onclick = () => row.type === "directory" ? folder(row.path, true) : file(row);
        }
        previous.disabled = page === 0;
        next.disabled = end >= usable.length;
        navigation.hidden = previous.disabled && next.disabled;
        const range = start + 1 === end ? `${end}` : `${start + 1}–${end}`;
        const count = usable.length === 0 ? `No matching items ${searchTerm ? "in the searched entries" : "in this listing"}.` : `Showing ${range} of ${usable.length} matching ${usable.length === 1 ? "item" : "items"}.`;
        const limited = !current.truncated ? "" : searchTerm ? " Search limit reached. Refine the name to narrow the results." :
            " Server folder limit reached. Unlisted files were not searched.";
        const scope = searchTerm ? " Filename search in this folder only." : "";
        status.textContent = `${current.path === "." ? "Project root" : current.path}.${scope} ${count}${limited}`;
        if (focusFirst) entries.querySelector("button")?.focus();
    }

    async function folder(path, moveFocus = false) {
        if (disposed) return;
        resetPreview();
        if (path !== requestedFolder) filter.value = "";
        requestedFolder = path;
        page = 0;
        retry.hidden = true;
        fullFiles.hidden = true;
        const request = operation;
        lookup = new AbortController();
        status.textContent = "Loading folder…";
        current = originalListing = null;
        searchTerm = null;
        draw();
        try {
            const listing = await storage.list(path, lookup.signal);
            if (request !== operation) return;
            current = originalListing = listing;
            requestedFolder = listing.path;
            fullFiles.href = `/console?${new URLSearchParams({ project: projectId, open: "project-folder", folder: listing.path })}`;
            fullFiles.hidden = false;
            draw();
            if (moveFocus) filter.focus();
        } catch (error) {
            if (request === operation) {
                status.textContent = error.code === "STORAGE_FORBIDDEN" ? "Files are unavailable here. File access requires Console admin and must be enabled." :
                    error.code === "STORAGE_NOT_FOUND" ? "Files are unavailable here. This folder or project no longer exists. No other folder was opened." :
                        "Files are unavailable here. Use the project's console if your session has file access.";
                retry.hidden = false;
                if (path !== ".") {
                    up.textContent = "Project root";
                    up.hidden = false;
                    up.disabled = false;
                }
                if (moveFocus) retry.focus();
            }
        }
    }

    async function searchFolder(moveFocus = false) {
        const term = filter.value.trim();
        const origin = originalListing;
        if (disposed || !origin?.truncated || !term || search.disabled) return;
        resetPreview();
        const request = operation;
        lookup = new AbortController();
        searching = true;
        search.disabled = true;
        navigation.hidden = true;
        entries.replaceChildren();
        status.textContent = "Searching filenames in this folder…";
        try {
            const listing = await storage.searchFolder(origin.path, term, lookup.signal);
            if (request !== operation || originalListing !== origin) return;
            current = listing;
            searchTerm = term;
            page = 0;
            draw(moveFocus);
            if (moveFocus && !current.entries.length) filter.focus();
        } catch (error) {
            if (request !== operation) return;
            current = originalListing;
            searchTerm = null;
            page = 0;
            draw();
            status.textContent = error.code === "STORAGE_FORBIDDEN" ? "Filename search requires current Console admin file access." :
                "Could not search this folder. The results below only use the loaded listing.";
            if (moveFocus) filter.focus();
        } finally {
            if (request === operation) searching = false;
        }
    }

    function showPreview() {
        preview.scrollIntoView({ block: "nearest" });
        if (!preview.contains(document.activeElement)) preview.focus({ preventScroll: true });
    }

    async function file(row) {
        if (disposed) return;
        resetPreview();
        const request = operation;
        lookup = new AbortController();
        preview.hidden = false;
        if (previewName) previewName.textContent = row.name;
        const textEligible = /\.(txt|md|json|csv|log)$/i.test(row.name) && Number.isSafeInteger(row.size) && row.size <= 256 * 1024;
        const avType = /\.wav$/i.test(row.name) ? audioType : /\.webm$/i.test(row.name) ? videoType : null;
        const imageType = /\.(png|jpe?g|webp)$/i.test(row.name);
        const mediaEligible = (avType || imageType) && Number.isSafeInteger(row.size) && row.size >= 1 && row.size <= (avType?.limit ?? IMAGE_LIMIT);
        const copy = fileDownload(downloads, projectId, row, lookup.signal,
            () => searchTerm ? searchFolder(true) : folder(requestedFolder, true), textEligible || mediaEligible);
        if (!row.revision) {
            body.textContent = "Preview unavailable until this folder is refreshed.";
            showPreview();
            return;
        }
        function previewFailed(error, message) {
            if (request !== operation) return;
            if (isListedFileStale(error)) {
                copy?.markStale();
                body.textContent = "This preview is no longer current.";
            } else { body.textContent = message; copy?.finishPreview(); }
            showPreview();
        }
        if (avType) {
            if (!mediaEligible) {
                body.textContent = `${avType.name} preview accepts supported ${avType.label} files up to ${avType.limit / 1024 ** 2} MiB.`;
                showPreview();
                return;
            }
            await media(row, request, lookup.signal, avType, previewFailed, copy?.finishPreview);
            return;
        }
        if (imageType) {
            if (!mediaEligible) {
                body.textContent = "This view accepts images between 1 byte and 1 MiB.";
                showPreview();
                return;
            }
            await picture(row, request, lookup.signal, previewFailed, copy?.finishPreview);
            return;
        }
        if (!textEligible) {
            body.textContent = "This file type or size has no preview here.";
            showPreview();
            return;
        }
        body.textContent = "Loading text preview…";
        try {
            const data = await storage.previewText(row.path, lookup.signal, row.revision);
            if (request !== operation) return;
            body.replaceChildren();
            const output = create(body, "pre");
            output.textContent = typeof data.content === "string"
                ? `${data.content.slice(0, 24000)}${data.content.length > 24000 ? "\n[Preview clipped]" : ""}`
                : data.unsupported_encoding ? "This file is not valid UTF-8. Download the original bytes or open the Console Files manager." : "This file does not have a text preview here.";
            if (typeof data.content === "string" && data.path === row.path && !data.binary && !data.too_large) {
                const editor = create(body, "a", "Open this file in the Console editor");
                editor.href = `/console?${new URLSearchParams({ project: projectId, open: "project-text", file: row.path })}`;
                editor.target = "_blank";
                editor.rel = "noopener";
            }
            copy?.finishPreview(data.textSha256, "text");
            showPreview();
        } catch (error) {
            previewFailed(error, error.code === "STORAGE_TOO_LARGE" ? "Text preview exceeds this Console's file size limit or 256 KiB." : "Text preview unavailable.");
        }
    }

    async function picture(row, request, signal, previewFailed, finishPreview) {
        body.textContent = "Loading image preview…";
        try {
            const data = await imagePreview(projectId, row, signal);
            if (request !== operation) return;
            if (!data) throw new Error("Unsupported image");
            finishPreview?.(data.previewSha256, "image");
            body.replaceChildren();
            const label = create(body, "p", `${row.name} · ${data.width} × ${data.height}`);
            label.className = "os-image-info";
            const size = create(body, "button", "Zoom image");
            size.type = "button";
            const well = create(body, "div");
            well.className = "os-image-well";
            const picture = create(well, "img");
            picture.alt = row.name;
            const decodeFailed = () => {
                if (request === operation) { body.textContent = "This image could not be decoded."; showPreview(); }
            };
            picture.addEventListener("load", () => {
                if (request !== operation) return;
                if (data.mime === "image/webp" && (picture.naturalWidth !== data.width || picture.naturalHeight !== data.height)) decodeFailed();
                else showPreview();
            }, { once: true });
            picture.addEventListener("error", decodeFailed, { once: true });
            picture.src = data.src;
            size.onclick = () => {
                const zoomed = well.classList.toggle("is-zoomed");
                size.textContent = zoomed ? "Fit image" : "Zoom image";
                picture.style.width = zoomed ? `${data.width * 2}px` : "";
            };
        } catch (error) {
            previewFailed(error, "Image unavailable. This view accepts small PNG, JPEG and simple static WebP files.");
        }
    }

    async function media(row, request, signal, format, previewFailed, finishPreview) {
        body.textContent = `Loading ${format.tag} preview…`;
        try {
            const data = await format.fetch(projectId, row, signal);
            if (request !== operation) return;
            if (!data) throw new Error("Unsupported media");
            finishPreview?.(data.previewSha256, format.tag);
            body.replaceChildren();
            const label = create(body, "p", `${row.name} · ${format.label}`);
            if (format.tag === "audio") label.textContent += ` · ${data.bits}-bit · ${data.seconds.toFixed(1)} s`;
            const player = create(body, format.tag);
            player.controls = true;
            player.preload = "metadata";
            player.setAttribute("aria-label", `${format.name} preview for ${row.name}`);
            player.setAttribute("controlslist", "nodownload noremoteplayback");
            player.disableRemotePlayback = true;
            if (format.tag === "video") {
                player.playsInline = true;
                player.disablePictureInPicture = true;
                player.controls = false;
                player.addEventListener("loadedmetadata", () => {
                    if (request !== operation || activeMedia?.player !== player) return;
                    if (player.videoWidth !== data.width || player.videoHeight !== data.height || !(player.duration > 0 && player.duration <= 180)) {
                        fail("Video preview is limited to the declared size and a maximum duration of three minutes.");
                        return;
                    }
                    label.textContent += ` · ${data.width} × ${data.height} · ${player.duration.toFixed(1)} s`;
                    player.controls = true;
                    preview.scrollIntoView({ block: "nearest" });
                }, { once: true });
                player.addEventListener("resize", () => {
                    if (player.videoWidth && (player.videoWidth !== data.width || player.videoHeight !== data.height)) {
                        fail("This video changed size during playback; it cannot be previewed here.");
                    }
                });
            }
            function fail(message) {
                if (request === operation && activeMedia?.player === player) {
                    clearMedia();
                    body.textContent = message;
                    showPreview();
                }
            }
            player.addEventListener("error", () => fail(`This browser could not play this ${format.label} file.`));
            const url = URL.createObjectURL(data.blob);
            activeMedia = { player, url };
            player.src = url;
            showPreview();
        } catch (error) {
            previewFailed(error, `${format.name} unavailable. This view accepts ${format.fileHint}.`);
        }
    }

    function changePage(delta) {
        resetPreview();
        page += delta;
        draw(true);
    }

    up.disabled = true;
    filter.disabled = true;
    retry.onclick = () => folder(requestedFolder, true);
    up.onclick = () => {
        if (current?.parent) folder(current.parent, true);
        else if (!retry.hidden && requestedFolder !== ".") folder(".", true);
    };
    previous.onclick = () => changePage(-1);
    next.onclick = () => changePage(1);
    filter.oninput = () => { resetPreview(); current = originalListing; searchTerm = null; page = 0; draw(); };
    search.onclick = () => searchFolder(true);
    if (standalone) folder(requestedFolder);
    else details.addEventListener("toggle", () => {
        if (disposed) return;
        if (details.open) folder(requestedFolder);
        else {
            resetPreview();
            current = originalListing = null;
            searchTerm = null;
            retry.hidden = true;
            fullFiles.hidden = true;
            draw();
        }
    });
    return { dispose() { disposed = true; resetPreview(); }, hide() {
        activeMedia?.player.pause();
        if (searching) { resetPreview(); draw(); }
    } };
}
