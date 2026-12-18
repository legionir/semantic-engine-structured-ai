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

// @ts-expect-error Host/project file authority is not in this preview SDK.
void OS.files;
// @ts-expect-error Trusted shell code cannot treat the version as mutable.
OS.schemaVersion = 2;
// @ts-expect-error The note write requires a reviewed numeric expected revision.
void OS.notes.save("0", "Invalid revision type");
