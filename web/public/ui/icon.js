/*
|--------------------------------------------------------------------------
| Inline icon set (UI-0.4)
|--------------------------------------------------------------------------
|
| Icons ship as inline SVG so no sprite request, font or CDN is needed
| under the strict CSP. `icon(name)` returns an element the caller sizes
| with CSS; the glyph itself inherits `currentColor`.
|--------------------------------------------------------------------------
*/

const GLYPHS = {
    home: "M12 3 3 10.5V21a1 1 0 0 0 1 1h5.5v-6h5v6H20a1 1 0 0 0 1-1V10.5z",
    chat: "M5 4h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-9l-4 3.5V17H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z",
    folder: "M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
    plus: "M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6z",
    close: "M6.4 5 5 6.4 10.6 12 5 17.6 6.4 19 12 13.4 17.6 19 19 17.6 13.4 12 19 6.4 17.6 5 12 10.6z",
    chevron: "M9.9 6.3 8.5 7.7 12.8 12l-4.3 4.3 1.4 1.4L15.6 12z",
    dots: "M12 8.2a1.9 1.9 0 1 0 0-3.8 1.9 1.9 0 0 0 0 3.8zm0 3.9a1.9 1.9 0 1 0 0 3.8 1.9 1.9 0 0 0 0-3.8zm0 7.7a1.9 1.9 0 1 0 0 3.8 1.9 1.9 0 0 0 0-3.8z",
    trash: "M9 3h6l1 2h4v2H4V5h4zM6 9h12l-1 12H7z",
    undo: "M12 5V1L6.5 6 12 11V7.5a5.5 5.5 0 1 1-5.5 5.5H4a8 8 0 1 0 8-8z",
    check: "M9.5 16.2 5.3 12l-1.4 1.4 5.6 5.6 12-12L20.1 5.6z",
    alert: "M12 2 1 21h22zm-1 7h2v6h-2zm0 8h2v2h-2z",
    search: "M10 3a7 7 0 1 0 4.2 12.6l4.6 4.6 1.4-1.4-4.6-4.6A7 7 0 0 0 10 3zm0 2a5 5 0 1 1 0 10 5 5 0 0 1 0-10z",
    branch: "M7 3a3 3 0 0 0-1 5.8V15a3 3 0 1 0 2 0v-1.8c.9-1 2-1.2 3-1.2h2.2A3 3 0 1 0 13 8H11c-1.9 0-3.4.8-4.6 2H7z",
    user: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm0 2c-4.1 0-7 2.3-7 5.2V21h14v-1.8c0-2.9-2.9-5.2-7-5.2z",
    send: "M3 20.5 21 12 3 3.5v6.6l12 1.9-12 1.9z",
    terminal: "M3 4h18a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zm2 3v10h14V7zm1.2 1.7 3.1 3.3-3.1 3.3 1.4 1.4 4.4-4.7-4.4-4.7zM12.5 15H18v2h-5.5z",
    retry: "M12 4V1L7 6l5 5V7a5 5 0 1 1-5 5H5a7 7 0 1 0 7-8z",
    sliders: "M7 4a2.5 2.5 0 0 0-2.4 2H3v2h1.6A2.5 2.5 0 0 0 9.4 8H21V6H9.4A2.5 2.5 0 0 0 7 4zm10 7a2.5 2.5 0 0 0-2.4 2H3v2h11.6a2.5 2.5 0 0 0 4.8 0H21v-2h-1.6a2.5 2.5 0 0 0-2.4-2z"
};

const SVG_NS = "http://www.w3.org/2000/svg";

export function icon(name, { size, label } = {}) {

    const svg = document.createElementNS(SVG_NS, "svg");

    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("class", "s-icon");
    svg.setAttribute("fill", "currentColor");
    svg.setAttribute("aria-hidden", label ? "false" : "true");
    svg.setAttribute("focusable", "false");

    if (label) {
        svg.setAttribute("role", "img");
        const title = document.createElementNS(SVG_NS, "title");
        title.textContent = label;
        svg.append(title);
    }

    if (size) {
        svg.style.width = `${size}px`;
        svg.style.height = `${size}px`;
    }

    for (const d of GLYPHS[name] ? [GLYPHS[name]] : []) {
        const path = document.createElementNS(SVG_NS, "path");
        path.setAttribute("d", d);
        svg.append(path);
    }

    return svg;
}

export const ICON_NAMES = Object.keys(GLYPHS);
