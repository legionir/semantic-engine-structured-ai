/*
|--------------------------------------------------------------------------
| Segmented controls (UI-5.5)
|--------------------------------------------------------------------------
|
| On a narrow phone the segments of a segmented control may not fit, so
| the row scrolls. One delegated listener keeps the tapped segment in
| view by gliding it to the middle of the row. Installing twice is a
| no-op; the returned function removes the listener again.
|--------------------------------------------------------------------------
*/

import { prefersReducedMotion } from "./motion.js";
let installed = null;

export function installSegmentScroll(doc = globalThis.document) {

    if (!doc) return () => {};
    if (installed) return installed.dispose;

    const onClick = event => {

        const target = event.target;
        const segment = target && typeof target.closest === "function"
            ? target.closest(".segmented .segment")
            : null;

        if (segment && typeof segment.scrollIntoView === "function") {
            segment.scrollIntoView({ inline: "center", block: "nearest", behavior: prefersReducedMotion() ? "auto" : "smooth" });
        }
    };

    doc.addEventListener("click", onClick, true);

    const dispose = () => {
        doc.removeEventListener("click", onClick, true);
        if (installed && installed.dispose === dispose) installed = null;
    };

    installed = { dispose };

    return dispose;
}
