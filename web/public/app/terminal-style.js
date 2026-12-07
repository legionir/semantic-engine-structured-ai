/*
|--------------------------------------------------------------------------
| Terminal look: applying it
|--------------------------------------------------------------------------
|
| Puts the chosen look (terminal-prefs.js) on the attached xterm.js screen:
| the font is loaded before xterm measures its cells, then the screen is
| fitted again. Wrap on: the columns follow the width. Wrap off: the screen
| is TERMINAL_LIMITS.noWrapCols wide and scrolls sideways, so a long line
| (a table, a log) stays on one row. Full screen fills the window with the
| terminal (a class, so it also works where the Fullscreen API does not).
|--------------------------------------------------------------------------
*/

import { fontById, normalizeTerminalStyle, saveTerminalStyle, TERMINAL_LIMITS, terminalOptions } from "./terminal-prefs.js";


/* the font's faces are fetched before xterm measures its cells with them */
export async function ensureTerminalFont(style) {

    try {
        const fonts = typeof document !== "undefined" ? document.fonts : null;
        if (!fonts || typeof fonts.load !== "function") return;
        await Promise.all(fontById(normalizeTerminalStyle(style).font).faces.map(face => fonts.load(face)));
    } catch {
        /* a font that cannot load leaves the next one in the list */
    }
}


export function fitScreen(current, style) {

    if (!current) return;

    const wrap = normalizeTerminalStyle(style).wrap;

    try {

        current.host.classList.toggle("no-wrap", !wrap);

        if (wrap || typeof current.fit.proposeDimensions !== "function") {
            current.fit.fit();
            return;
        }

        const proposed = current.fit.proposeDimensions();
        if (!proposed || !proposed.rows) return;

        /* one row less: the sideways scrollbar takes its height */
        const rows = Math.max(2, proposed.rows - 1);
        if (current.term.cols !== TERMINAL_LIMITS.noWrapCols || current.term.rows !== rows) {
            current.term.resize(TERMINAL_LIMITS.noWrapCols, rows);
        }

    } catch {
        /* the dialog is hidden or not laid out yet */
    }
}


/* the look on the attached screen, once its font has loaded */
export async function applyStyle(current, style, isCurrent) {

    if (!current) return;

    await ensureTerminalFont(style);

    if (!isCurrent()) return;

    const options = terminalOptions(style);

    for (const [key, value] of Object.entries(options)) {
        if (current.term.options[key] !== value) current.term.options[key] = value;
    }

    fitScreen(current, style);
}


/* the buttons and the Aa panel: each change is saved, then drawn */
export function createStyleActions({ terminal, changed, screen, modal }) {

    const update = patch => {
        const target = terminal();
        target.style = saveTerminalStyle({ ...target.style, ...patch });
        changed();
        const current = screen();
        void applyStyle(current, target.style, () => screen() === current);
    };

    return {

        setFont: font => update({ font }),

        setSize: size => update({ size }),

        stepSize(delta) {
            const options = terminalOptions(terminal().style);
            update({ size: Math.min(TERMINAL_LIMITS.maxSize, Math.max(TERMINAL_LIMITS.minSize, options.fontSize + delta)) });
        },

        setLineHeight: lineHeight => update({ lineHeight: Number(lineHeight) }),

        setCursor: cursor => update({ cursor }),

        toggleWrap: () => update({ wrap: !terminal().style.wrap }),

        resetStyle: () => update({ font: null, size: null, lineHeight: null, cursor: null, wrap: true }),

        toggleStylePanel() {
            const target = terminal();
            target.stylePanel = !target.stylePanel;
            changed();
        },

        toggleFullscreen() {
            const target = terminal();
            target.fullscreen = !target.fullscreen;
            modal()?.element?.classList.toggle("terminal-fullpage", target.fullscreen);
            changed();
            const current = screen();
            /* the size changes with the layout; fit once it has settled */
            const refit = () => fitScreen(current, target.style);
            if (typeof requestAnimationFrame === "function") requestAnimationFrame(refit);
            else refit();
        }
    };
}
