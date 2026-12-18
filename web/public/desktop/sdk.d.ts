/** The already-authorized operator Desktop client. The server owns permission checks. */
export type SdkVersion = 1;

type CardIdentity = Readonly<{ id: string; name: string; version: string }>;
type Installed = Readonly<{ status: "installed"; body: string }>;
type AppInWindow = Readonly<{ kind?: never; section?: never }>;
type WidgetInSection = Readonly<{ kind: "widget"; section: string }>;

export type CatalogCard = CardIdentity & (
    (AppInWindow & (Installed | Readonly<{
        status: "disabled" | "service-unavailable" | "access-required"; body: null;
    }>)) |
    (WidgetInSection & (Installed | Readonly<{ status: "disabled"; body: null }>))
);

export type CardsPage = Readonly<{ schemaVersion: SdkVersion }> & (
    Readonly<{
        cards: ReadonlyArray<CatalogCard>; nextOffset: number | null;
        notesEnabled: boolean; catalogAvailable?: never;
    }> |
    Readonly<{
        cards: readonly []; nextOffset: null;
        notesEnabled: false; catalogAvailable: false;
    }>
);

export type NoteSnapshot = Readonly<{
    schemaVersion: SdkVersion; revision: number; text: string; updatedAt: number | null;
}>;

export type ProjectStorageEntry = Readonly<{
    name: string; path: string;
} & ({ type: "file"; size: number; revision?: string } | { type: "directory"; size: null })>;

export type ProjectFolderListing = Readonly<{
    path: string; parent: string | null; truncated: boolean; entries: ReadonlyArray<ProjectStorageEntry>;
}>;

export type ProjectStorage = Readonly<{
    list(path?: string, signal?: AbortSignal): Promise<ProjectFolderListing>;
    searchFolder(path: string, term: string, signal?: AbortSignal): Promise<ProjectFolderListing>;
    previewText(path: string, signal?: AbortSignal, revision?: string): Promise<Readonly<{
        path: string; binary: boolean; too_large: boolean; unsupported_encoding: boolean; content: string | null; textSha256?: string;
    }>>;
    readBytes(path: string, limit: number, signal?: AbortSignal, revision?: string, previewSha256?: string): Promise<Uint8Array>;
    previewBytes(path: string, limit: number, signal: AbortSignal | undefined, revision: string): Promise<Readonly<{ bytes: Uint8Array; previewSha256: string }>>;
}>;

export type PreviewOs = Readonly<{
    schemaVersion: SdkVersion;
    app: Readonly<{ cards(offset?: number, term?: string, signal?: AbortSignal): Promise<CardsPage> }>;
    storage: Readonly<{
        project(projectId: string): ProjectStorage;
        app: Readonly<{ notes(signal?: AbortSignal): Promise<Readonly<{ name: "Notes.txt"; revision: number; text: string }>> }>;
    }>;
    notes: Readonly<{
        read(): Promise<NoteSnapshot>;
        save(expectedRevision: number, text: string): Promise<NoteSnapshot>;
    }>;
}>;

export const OS: PreviewOs;
