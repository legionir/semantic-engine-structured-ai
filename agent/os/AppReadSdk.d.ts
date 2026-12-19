// Private App-read preview only. Not the trusted Desktop SDK or a grant.
export type AppOwnedReadCapability = "os.storage.app.read";
export type AppReadRequest = Readonly<{ capability: AppOwnedReadCapability; item: string }>;
export type AppReadResult = { outcome: "read"; bytes: Uint8Array }
    | { outcome: "denied" | "missing" | "approval-required" };
export type AppReadSdk = Readonly<{ sdkVersion: 1; storage: Readonly<{ app: Readonly<{
    read(item: string): Promise<AppReadResult>;
}> }> }>;
export type PrivateReadDeclaration = {
    schemaVersion: 1;
    id: string;
    name: string;
    version: string;
    type: "application";
    scope: { kind: "project"; id: string };
    sdkVersion: 1;
    runtime: { kind: "declarative"; entry: "text-card" };
    capabilities: [AppOwnedReadCapability];
    dependencies: [];
    resources?: { maxViewBytes: number };
    lifecycle?: { mode: "operator-managed"; autoStart: false };
    view: { kind: "text-card"; body: string };
};
export function createAppReadSdk(declaration: PrivateReadDeclaration,
    invoke: (request: AppReadRequest) => Promise<AppReadResult>): AppReadSdk;
