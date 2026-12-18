/*
|--------------------------------------------------------------------------
| Files: upload
|--------------------------------------------------------------------------
|
| Sends each picked (or dropped) file's raw bytes to PUT /api/files/upload,
| one at a time, into the folder the Files dialog shows. A name that
| already exists is replaced only after the operator confirms; a skipped
| file is not an error. The batch stays bound to the verified project and
| folder. Replacement and refresh require that folder to still be visible.
| Called by files-controller.js with its helpers.
*/

import { touch } from "./store.js";
import { apiRequest, query } from "./operator-api.js";


export async function uploadFiles(list, { files, changed, confirmed, scoped, join, validName, refresh, active }) {
    const target = files();
    const picked = Array.from(list || []).filter(file => file && typeof file.name === "string" && validName(file.name));
    if (picked.length === 0 || target.upload?.active || target.loading || !target.listing) return false;
    const dir = target.listing.path;
    const projectId = target.projectId;
    const stillHere = () => active() && files() === target && target.projectId === projectId && target.listing?.path === dir && !target.loading;
    const upload = { active: true, total: picked.length, done: 0, current: "", failed: [] };
    target.upload = upload;
    target.error = null;
    changed();

    const errors = [];

    for (const file of picked) {
        upload.current = file.name;
        touch("files");
        const filePath = join(dir, file.name);
        const send = revision => apiRequest(`/api/files/upload${query(scoped({ path: filePath, review_upload: "1",
            overwrite: revision ? "1" : undefined, expected_upload_revision: revision }, projectId))}`, {
            method: "PUT",
            headers: { "content-type": "application/octet-stream" },
            body: file
        });
        let result = await send();
        if (result.status === 409 && result.payload?.exists) {
            const revision = result.payload.uploadRevision;
            if (typeof revision !== "string" || !/^[a-f0-9]{64}(?![\s\S])/.test(revision)) {
                result = { ok: false, error: "No current replacement review is available. Refresh and choose the file again." };
            } else {
                const workspace = projectId ? `project ${projectId}` : "the default workspace";
                result = stillHere() && (await confirmed(`${filePath} already exists in ${workspace}. Replace it with the uploaded file?`, "Replace", "danger")) && stillHere()
                    ? await send(revision)
                    : { ok: false, error: "skipped" };
            }
        }
        if (!result.ok) {
            upload.failed.push(file.name);
            if (result.error !== "skipped") errors.push(`${file.name}: ${result.error}`);
        }
        upload.done++;
    }

    upload.active = false;
    upload.current = "";
    changed();
    if (!stillHere()) return upload.failed.length === 0;
    await refresh(dir);
    /* after the refresh, which clears the error of the listing */
    if (errors.length && stillHere()) {
        target.error = errors.join(" · ");
        changed();
    }

    return upload.failed.length === 0;
}
