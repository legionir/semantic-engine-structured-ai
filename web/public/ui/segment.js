/*
|--------------------------------------------------------------------------
| Segmented controls (UI-5.5)
|--------------------------------------------------------------------------
|
| On a narrow phone the segments of a segmented control may not fit, so
| the row scrolls. One delegated listener keeps the tapped segment in
| view by gliding it to the middle of the row.
|--------------------------------------------------------------------------
*/

let installed = false;

export function installSegmentScroll(doc = globalThis.document) {

    if (installed || !doc) return;
    installed = true;

    doc.addEventListener("click", event => {

        const target = event.target;
        const segment = target && typeof target.closest === "function"
            ? target.closest(".segmented .segment")
            : null;

        if (segment && typeof segment.scrollIntoView === "function") {
            segment.scrollIntoView({ inline: "center", block: "nearest", behavior: "smooth" });
        }
    }, true);
}
