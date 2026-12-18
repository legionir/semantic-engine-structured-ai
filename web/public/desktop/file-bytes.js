import { OS } from "./sdk.js";

export async function fileBytes(projectId, file, limit, cancel, revision, previewSha256) {
    return OS.storage.project(projectId).readBytes(file, limit, cancel, revision, previewSha256);
}

export async function filePreviewBytes(projectId, row, limit, cancel) {
    return OS.storage.project(projectId).previewBytes(row.path, limit, cancel, row.revision);
}
