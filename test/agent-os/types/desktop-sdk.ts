import { OS, type CatalogCard, type NoteSnapshot, type SdkVersion } from "../../../web/public/desktop/sdk.js";

const version: SdkVersion = OS.schemaVersion;
const exactV1: 1 = version;
void exactV1;

export async function renderPreview(signal: AbortSignal): Promise<string[]> {
    const page = await OS.app.cards(0, "Welcome", signal);
    if (page.catalogAvailable === false) return [];
    return page.cards.map((card: CatalogCard) => card.status === "installed" ? card.body : card.name);
}

export async function savedDraft(): Promise<NoteSnapshot> {
    const current = await OS.notes.read();
    return OS.notes.save(current.revision, current.text);
}

export async function projectPaths(signal: AbortSignal): Promise<string[]> {
    const files = OS.storage.project("prj-fixture");
    const { entries } = await files.list(".", signal);
    return entries.filter(item => item.type === "file" && item.size >= 0).map(item => item.path);
}

export async function searchedProjectNames(signal: AbortSignal): Promise<string[]> {
    const { entries } = await OS.storage.project("prj-fixture").searchFolder("notes", "meeting", signal);
    return entries.map(item => item.name);
}

export async function reviewedProjectCopy(signal: AbortSignal): Promise<Uint8Array | null> {
    const storage = OS.storage.project("prj-fixture");
    const { entries } = await storage.list(".", signal);
    const entry = entries.find(item => item.type === "file" && item.revision);
    if (!entry || entry.type !== "file" || !entry.revision) return null;
    const preview = await storage.previewText(entry.path, signal, entry.revision);
    return storage.readBytes(entry.path, 4 * 1024 * 1024, signal, entry.revision, preview.textSha256);
}

export async function boundMediaCopy(signal: AbortSignal, path: string, revision: string): Promise<Uint8Array> {
    const storage = OS.storage.project("prj-fixture");
    const limit = 1024 * 1024;
    const { previewSha256 } = await storage.previewBytes(path, limit, signal, revision);
    return storage.readBytes(path, limit, signal, revision, previewSha256);
}

// @ts-expect-error A project must be selected explicitly.
void OS.storage.project();
// @ts-expect-error This client has no file mutation method.
void OS.storage.project("prj-fixture").remove("draft.txt");
export async function fixedAppDocument(signal: AbortSignal): Promise<"Notes.txt"> {
    return (await OS.storage.app.notes(signal)).name;
}

// @ts-expect-error No arbitrary App Storage identity or path can be supplied.
void OS.storage.app.notes("some-app");
// @ts-expect-error No host file authority exists in this preview SDK.
void OS.files;
// @ts-expect-error Trusted shell code cannot treat the version as mutable.
OS.schemaVersion = 2;
// @ts-expect-error The note write requires a reviewed numeric expected revision.
void OS.notes.save("0", "Invalid revision type");
