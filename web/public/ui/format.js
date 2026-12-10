/*
| Shared formatting helpers. One implementation for the whole app, so a
| size reads the same on the home page and in the console.
*/


export function formatBytes(value) {

    if (value === null || value === undefined || !Number.isFinite(Number(value))) return "";

    const size = Number(value);

    if (size < 1024) return `${size} B`;
    if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
    if (size < 1024 * 1024 * 1024) return `${(size / 1024 / 1024).toFixed(1)} MB`;
    if (size < 1024 * 1024 * 1024 * 1024) return `${(size / 1024 / 1024 / 1024).toFixed(1)} GB`;
    if (size < 1024 * 1024 * 1024 * 1024 * 1024) return `${(size / 1024 / 1024 / 1024 / 1024).toFixed(1)} TB`;

    return `${(size / 1024 / 1024 / 1024 / 1024 / 1024).toFixed(1)} PB`;
}
