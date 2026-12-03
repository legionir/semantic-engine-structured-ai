/*
|--------------------------------------------------------------------------
| Terminal look
|--------------------------------------------------------------------------
|
| What the operator chose for the system terminal: the font, its size, the
| line height, the cursor and whether long lines wrap. Kept in this
| browser only (localStorage), so a phone and a desktop can differ. Two
| fonts ship with the console (vendor/fonts, styles/terminal.css):
|
| - JetBrains Mono: clear letters, 0/O and 1/l/I told apart; ligatures
|   stay off, so "!=" or "->" show what is typed. Persian falls back to
|   Vazir Code.
| - Vazir Code Hack: a monospace with Persian letters; Latin is Hack.
|
| A size left on "auto" follows the device: smaller on a phone so a usual
| command's help fits without wrapping mid-word as often.
|--------------------------------------------------------------------------
*/

const STORAGE_KEY = "structured-ai.terminal-style";

export const TERMINAL_LIMITS = Object.freeze({
    minSize: 9,
    maxSize: 24,
    phoneSize: 11.5,
    desktopSize: 13,
    /* without wrapping a line is this wide; the screen scrolls sideways */
    noWrapCols: 250
});

const SYSTEM_MONO = "ui-monospace, SFMono-Regular, \"SF Mono\", Menlo, Consolas, \"Liberation Mono\", monospace";

export const TERMINAL_FONTS = Object.freeze([
    Object.freeze({
        id: "jetbrains",
        label: "JetBrains Mono",
        family: `"Terminal JetBrains Mono", "Terminal Vazir Code", ${SYSTEM_MONO}`,
        faces: Object.freeze(["400 13px \"Terminal JetBrains Mono\"", "700 13px \"Terminal JetBrains Mono\""])
    }),
    Object.freeze({
        id: "vazir",
        label: "Vazir Code (Persian)",
        family: `"Terminal Vazir Code", ${SYSTEM_MONO}`,
        faces: Object.freeze(["400 13px \"Terminal Vazir Code\""])
    }),
    Object.freeze({
        id: "system",
        label: "System monospace",
        family: SYSTEM_MONO,
        faces: Object.freeze([])
    })
]);

/* the terminal stays dark in both console themes, as terminals usually do */
export const TERMINAL_THEME = Object.freeze({
    background: "#0a0e17",
    foreground: "#e9edf7",
    cursor: "#6d9bff",
    cursorAccent: "#0a0e17",
    /* the scrollbar lane's edge was a thin light line down the right side */
    overviewRulerBorder: "#0a0e17",
    selectionBackground: "rgba(109, 155, 255, 0.35)",
    scrollbarSliderBackground: "rgba(148, 163, 184, 0.45)",
    scrollbarSliderHoverBackground: "rgba(148, 163, 184, 0.72)",
    scrollbarSliderActiveBackground: "rgba(148, 163, 184, 0.92)"
});

export const LINE_HEIGHTS = Object.freeze([1, 1.1, 1.2, 1.35]);

export const CURSOR_STYLES = Object.freeze(["block", "bar", "underline"]);

const DEFAULTS = Object.freeze({
    font: "jetbrains",
    size: null,
    lineHeight: 1,
    cursor: "block",
    wrap: true
});


export function fontById(id) {

    return TERMINAL_FONTS.find(font => font.id === id) || TERMINAL_FONTS[0];
}


export function normalizeTerminalStyle(raw) {

    const value = raw && typeof raw === "object" ? raw : {};
    const size = Number(value.size);

    return {
        font: TERMINAL_FONTS.some(font => font.id === value.font) ? value.font : DEFAULTS.font,
        size: value.size === null || value.size === undefined || !Number.isFinite(size)
            ? null
            : Math.min(TERMINAL_LIMITS.maxSize, Math.max(TERMINAL_LIMITS.minSize, Math.round(size * 2) / 2)),
        lineHeight: LINE_HEIGHTS.includes(Number(value.lineHeight)) ? Number(value.lineHeight) : DEFAULTS.lineHeight,
        cursor: CURSOR_STYLES.includes(value.cursor) ? value.cursor : DEFAULTS.cursor,
        wrap: value.wrap !== false
    };
}


function storage() {

    try {
        return typeof globalThis !== "undefined" && globalThis.localStorage ? globalThis.localStorage : null;
    } catch {
        return null;
    }
}


export function loadTerminalStyle() {

    try {
        const raw = storage()?.getItem(STORAGE_KEY);
        return normalizeTerminalStyle(raw ? JSON.parse(raw) : null);
    } catch {
        return normalizeTerminalStyle(null);
    }
}


export function saveTerminalStyle(style) {

    const clean = normalizeTerminalStyle(style);

    try {
        storage()?.setItem(STORAGE_KEY, JSON.stringify(clean));
    } catch {
        /* private mode or full: the choice lasts for this page only */
    }

    return clean;
}


function isPhone() {

    try {
        return typeof matchMedia === "function" && matchMedia("(max-width: 639.98px)").matches;
    } catch {
        return false;
    }
}


/* the size on screen: the chosen one, or the device's */
function effectiveSize(style, phone = isPhone()) {

    if (style && style.size !== null && style.size !== undefined) return style.size;

    return phone ? TERMINAL_LIMITS.phoneSize : TERMINAL_LIMITS.desktopSize;
}


/* the xterm.js options that carry the look */
export function terminalOptions(style, phone = isPhone()) {

    const clean = normalizeTerminalStyle(style);

    return {
        fontFamily: fontById(clean.font).family,
        fontSize: effectiveSize(clean, phone),
        lineHeight: clean.lineHeight,
        cursorStyle: clean.cursor
    };
}
