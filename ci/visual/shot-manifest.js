"use strict";

// Shared by the capture and the gate. Do not infer expected screenshots
// from a fresh directory or a baseline checkout: either could be incomplete.
const WIDTHS = Object.freeze([360, 390, 412, 768, 1440]);
const THEMES = Object.freeze(["light", "dark"]);
const PAGE_NAMES = Object.freeze(["home-dashboard", "home-chat", "home-projects", "console-chat"]);
const NARROW_TABS = Object.freeze(["console-terminal", "console-files", "console-more"]);
const WIDE_TABS = Object.freeze(["console-wide"]);
const expectedShots = Object.freeze(THEMES.flatMap(theme => WIDTHS.flatMap(width =>
    [...PAGE_NAMES, ...(width >= 768 ? WIDE_TABS : NARROW_TABS)].map(name => `${theme}-${width}-${name}.png`)
)));

module.exports = { WIDTHS, THEMES, PAGE_NAMES, NARROW_TABS, WIDE_TABS, expectedShots };
