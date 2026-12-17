/*
|--------------------------------------------------------------------------
| Terminal look: the controls
|--------------------------------------------------------------------------
|
| Three icon buttons in the terminal's head (Aa: font and size, Wrap,
| Full screen) and the Aa panel: font, size, line height and cursor. The
| panel floats over the screen on a desktop and is a bottom sheet on a
| phone (styles/terminal.css).
|--------------------------------------------------------------------------
*/

import { html } from "./dom.js";
import { CURSOR_STYLES, LINE_HEIGHTS, TERMINAL_FONTS, TERMINAL_LIMITS, terminalOptions } from "./terminal-prefs.js";


export function TerminalTools({ terminal, actions, fullscreen = true }) {

    const style = terminal.style;

    return html`<div class="terminal-tools" role="toolbar" aria-label="Terminal look">
        <button
            type="button"
            class=${`terminal-tool terminal-tool-style${terminal.stylePanel ? " active" : ""}`}
            aria-pressed=${Boolean(terminal.stylePanel)}
            aria-label="Font and size"
            title="Font and size"
            onClick=${() => actions.toggleStylePanel()}
        ></button>
        <button
            type="button"
            class=${`terminal-tool terminal-tool-wrap${style.wrap ? " active" : ""}`}
            aria-pressed=${style.wrap}
            aria-label="Wrap long lines"
            title=${style.wrap ? "Long lines wrap (click: one row, scroll sideways)" : "Long lines stay on one row (click: wrap)"}
            onClick=${() => actions.toggleWrap()}
        ></button>
        ${fullscreen ? html`<button
            type="button"
            class=${`terminal-tool terminal-tool-full${terminal.fullscreen ? " active" : ""}`}
            aria-pressed=${Boolean(terminal.fullscreen)}
            aria-label=${terminal.fullscreen ? "Leave full screen" : "Full screen"}
            title=${terminal.fullscreen ? "Leave full screen" : "Full screen"}
            onClick=${() => actions.toggleFullscreen()}
        ></button>` : null}
    </div>`;
}


function lineHeightLabel(value) {

    return value === 1 ? "Compact" : `${value}×`;
}


export function TerminalStylePanel({ terminal, actions }) {

    if (!terminal.stylePanel) return null;

    const style = terminal.style;
    const size = terminalOptions(style).fontSize;

    return html`<div class="terminal-style-backdrop" onClick=${() => actions.toggleStylePanel()}></div>
    <section class="terminal-style-panel" role="dialog" aria-label="Terminal font and size">
        <header class="terminal-style-head">
            <strong>Font and size</strong>
            <button type="button" class="terminal-style-close" aria-label="Close" onClick=${() => actions.toggleStylePanel()}>✕</button>
        </header>
        <label class="terminal-style-row">
            <span>Font</span>
            <select class="terminal-style-select" data-field="font" onChange=${event => actions.setFont(event.target.value)}>
                ${TERMINAL_FONTS.map(font => html`<option value=${font.id} selected=${font.id === style.font}>${font.label}</option>`)}
            </select>
        </label>
        <div class="terminal-style-row">
            <span>Size</span>
            <div class="terminal-size">
                <button type="button" class="terminal-size-step" data-step="-1" aria-label="Smaller" disabled=${size <= TERMINAL_LIMITS.minSize} onClick=${() => actions.stepSize(-1)}>A−</button>
                <output class="terminal-size-value">${style.size === null ? `${size} (auto)` : String(size)}</output>
                <button type="button" class="terminal-size-step" data-step="1" aria-label="Larger" disabled=${size >= TERMINAL_LIMITS.maxSize} onClick=${() => actions.stepSize(1)}>A+</button>
            </div>
        </div>
        <label class="terminal-style-row">
            <span>Line height</span>
            <select class="terminal-style-select" data-field="lineHeight" onChange=${event => actions.setLineHeight(event.target.value)}>
                ${LINE_HEIGHTS.map(value => html`<option value=${String(value)} selected=${value === style.lineHeight}>${lineHeightLabel(value)}</option>`)}
            </select>
        </label>
        <label class="terminal-style-row">
            <span>Cursor</span>
            <select class="terminal-style-select" data-field="cursor" onChange=${event => actions.setCursor(event.target.value)}>
                ${CURSOR_STYLES.map(value => html`<option value=${value} selected=${value === style.cursor}>${value[0].toUpperCase() + value.slice(1)}</option>`)}
            </select>
        </label>
        <p class="terminal-style-sample" data-font=${style.font}>ls -la ~/projects 0O 1lI {} => سلام</p>
        <footer class="terminal-style-foot">
            <button type="button" class="terminal-style-reset" onClick=${() => actions.resetStyle()}>Reset</button>
        </footer>
    </section>`;
}
