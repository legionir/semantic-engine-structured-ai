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


export async function uploadFiles(list, { files, changed, confirmed, scoped, join, validName, refresh }) {
    const target = files();
    const picked = Array.from(list || []).filter(file => file && typeof file.name === "string" && validName(file.name));
    if (picked.length === 0 || target.upload?.active || target.loading || !target.listing) return false;
    const dir = target.listing.path;
    const projectId = target.projectId;
    const stillHere = () => files() === target && target.projectId === projectId && target.listing?.path === dir && !target.loading;
    const upload = { active: true, total: picked.length, done: 0, current: "", failed: [] };
    target.upload = upload;
    target.error = null;
    changed();

    const errors = [];

    for (const file of picked) {
        upload.current = file.name;
        touch("files");
        const filePath = join(dir, file.name);
        const send = overwrite => apiRequest(`/api/files/upload${query(scoped({ path: filePath, overwrite: overwrite ? "1" : undefined }, projectId))}`, {
            method: "PUT",
            headers: { "content-type": "application/octet-stream" },
            body: file
        });
        let result = await send(false);
        if (result.status === 409 && result.payload?.exists) {
            result = (await confirmed(`${filePath} already exists. Replace it with the uploaded file?`, "Replace", "danger")) && stillHere()
                ? await send(true)
                : { ok: false, error: "skipped" };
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
