const prefix = "/api/agent-os/v1/appearance/";
const hex = /^[a-f0-9]{64}$/;
const sri = /^sha256-[A-Za-z0-9+/]{43}=$/;
const assetName = /^[a-z][a-z0-9-]{0,39}\.(?:png|woff2)$/;
export const appearancePath = project => `${prefix}${project === null ? "desktop" : `project/${encodeURIComponent(project)}`}`;

export async function appearanceRequest(project, suffix = "", method = "GET", input) {
    const response = await fetch(`${appearancePath(project)}${suffix}`, { method, cache: "no-store", credentials: "same-origin", signal: AbortSignal.timeout(8000),
        ...(input === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(input) }) });
    if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw Object.assign(new Error(body?.error || "The appearance service is unavailable."), { status: response.status, code: body?.code });
    }
    return response.json();
}

export async function prepareAppearance(view, project) {
    if (!view) return null;
    if (![view.id, view.bundle, view.mountId].every(value => typeof value === "string" && hex.test(value)) || !sri.test(view.integrity)) throw new Error("Unverified appearance response.");
    const directory = `${appearancePath(project)}/files/${view.bundle}/${view.id}/`;
    if (view.css !== `${directory}theme.css` || !Array.isArray(view.assets) || view.assets.length > 6) throw new Error("Unverified appearance resources.");
    const expiry = AbortSignal.timeout(7000);
    await Promise.all(view.assets.map(async asset => {
        if (!asset.href.startsWith(directory) || !assetName.test(asset.href.slice(directory.length)) || !sri.test(asset.integrity) ||
            !["image/png", "font/woff2"].includes(asset.mime)) throw new Error("Unverified appearance resource.");
        try {
            const response = await fetch(asset.href, { signal: expiry, credentials: "same-origin", cache: "no-store", integrity: asset.integrity });
            if (!response.ok || response.headers.get("content-type") !== asset.mime) throw new Error("Theme asset response was not verified.");
            const bytes = await response.blob();
            if (asset.mime === "image/png") (await createImageBitmap(bytes)).close();
        } catch { throw new Error("A reviewed theme asset could not load. Your current appearance was not changed."); }
    }));
    const style = document.createElement("link");
    style.rel = "stylesheet";
    style.integrity = view.integrity;
    style.href = globalThis.StructuredAiBasePath?.prefixed(view.css) || view.css;
    try {
        await new Promise((resolve, reject) => {
            const fail = () => reject(new Error("Verified theme CSS could not load."));
            if (expiry.aborted) { fail(); return; }
            expiry.addEventListener("abort", fail, { once: true });
            style.onload = () => { expiry.removeEventListener("abort", fail); resolve(); };
            style.onerror = fail;
            document.head.append(style);
        });
    } catch (error) { style.remove(); throw error; }
    return { style, view };
}

export function selectAppearance(node, mounted, builtIn = false) {
    if (mounted) node.dataset.osLook = mounted.view.mountId;
    else delete node.dataset.osLook;
    node.toggleAttribute("data-os-built-in", builtIn && !mounted);
}
