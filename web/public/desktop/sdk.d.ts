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

export type PreviewOs = Readonly<{
    schemaVersion: SdkVersion;
    app: Readonly<{ cards(offset?: number, term?: string, signal?: AbortSignal): Promise<CardsPage> }>;
    notes: Readonly<{
        read(): Promise<NoteSnapshot>;
        save(expectedRevision: number, text: string): Promise<NoteSnapshot>;
    }>;
}>;

export const OS: PreviewOs;
