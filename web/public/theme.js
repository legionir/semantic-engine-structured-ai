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

    function apply() {
        var choice = read();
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

    window.StructuredAiTheme = { choices: CHOICES, get: read, set: set, cycle: cycle, resolved: function () { return resolved(read()); } };

    apply();
})();
