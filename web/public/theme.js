/*
|--------------------------------------------------------------------------
| Theme: System, Light or Dark
|--------------------------------------------------------------------------
|
| Loaded in <head> before the styles paint, so the page never flashes the
| other theme. The choice lives in localStorage; System follows the
| operating system and changes with it. The More menu's Theme button
| cycles the choice through window.StructuredAiTheme.
*/
(function () {
    "use strict";

    var KEY = "structured-ai-theme";
    var CHOICES = ["system", "light", "dark"];
    var media = window.matchMedia ? window.matchMedia("(prefers-color-scheme: light)") : null;

    function read() {
        try {
            var value = window.localStorage.getItem(KEY);
            return CHOICES.indexOf(value) === -1 ? "system" : value;
        } catch (error) {
            return "system";
        }
    }

    function resolved(choice) {
        if (choice === "light" || choice === "dark") return choice;
        return media && media.matches ? "light" : "dark";
    }

    /* F0-6 ui-next flag: ?ui=next persists to localStorage and toggles
       <html>.ui-next so new styles stay scoped until rollout (Q7-8). */
    var UI_KEY = "structured-ai-ui";
    function readUi() {
        try {
            var q = null;
            try { q = new URLSearchParams(window.location.search).get("ui"); } catch (e) { q = null; }
            if (q === "next" || q === "stable" || q === "default") {
                try { window.localStorage.setItem(UI_KEY, q === "next" ? "next" : "stable"); } catch (e) {}
                return q === "next" ? "next" : "stable";
            }
            var stored = window.localStorage.getItem(UI_KEY);
            return stored === "next" ? "next" : "stable";
        } catch (error) { return "stable"; }
    }
    function applyUi() {
        try {
            if (readUi() === "next") document.documentElement.classList.add("ui-next");
            else document.documentElement.classList.remove("ui-next");
            document.documentElement.setAttribute("data-ui", readUi());
        } catch (error) {}
    }

    function apply() {
        var choice = read();
        applyUi();
        document.documentElement.setAttribute("data-theme", resolved(choice));
        document.documentElement.setAttribute("data-theme-choice", choice);
        try {
            document.dispatchEvent(new CustomEvent("themechange", { detail: { choice: choice, theme: resolved(choice) } }));
        } catch (error) { /* old browsers: the attribute is enough */ }
    }

    function set(choice) {
        try {
            window.localStorage.setItem(KEY, CHOICES.indexOf(choice) === -1 ? "system" : choice);
        } catch (error) { /* private mode: this page only */ }
        apply();
    }

    function cycle() {
        set(CHOICES[(CHOICES.indexOf(read()) + 1) % CHOICES.length]);
        return read();
    }

    if (media) {
        var onChange = function () { if (read() === "system") apply(); };
        if (media.addEventListener) media.addEventListener("change", onChange);
        else if (media.addListener) media.addListener(onChange);
    }

    function setUi(v) {
        try { window.localStorage.setItem(UI_KEY, v === "next" ? "next" : "stable"); } catch (e) {}
        applyUi();
        return readUi();
    }

    window.StructuredAiTheme = { choices: CHOICES, get: read, set: set, cycle: cycle, resolved: function () { return resolved(read()); }, ui: readUi, setUi: setUi };

    apply();
})();
