import { OS } from "./sdk.js";

export async function fileBytes(projectId, file, limit, cancel, revision, textSha256) {
    return OS.storage.project(projectId).readBytes(file, limit, cancel, revision, textSha256);
}
