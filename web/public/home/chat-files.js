/*
| Home chat: files picked or pasted into the composer, read as data URLs.
| Split out of chat.js (HC-0) so the chat module stays under its cap.
*/

export const FILE_LIMIT_BYTES = 20 * 1024 * 1024;


function readFile(file) {

    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ""));
        reader.onerror = () => reject(reader.error || new Error(`could not read ${file.name}`));
        reader.readAsDataURL(file);
    });
}


/* → { files: [{ name, type, size, data }], error } (the last error, or "") */
export async function readFiles(fileList, limit = FILE_LIMIT_BYTES) {

    const files = [];
    let error = "";

    for (const file of [...(fileList || [])]) {

        if (file.size > limit) {
            error = `${file.name} is larger than ${limit / 1024 / 1024} MB`;
            continue;
        }

        try {
            files.push({ name: file.name || "pasted image", type: file.type, size: file.size, data: await readFile(file) });
        } catch (failure) {
            error = failure.message;
        }
    }

    return { files, error };
}
