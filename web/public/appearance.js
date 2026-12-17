/*
|--------------------------------------------------------------------------|
| Appearance: text size, motion, haptics (G6-6)
|--------------------------------------------------------------------------|
| A pre-paint head script like theme.js: the choice lives in
| localStorage, applies before the styles paint (no text reflow flash),
| and the rest of the app reads it off <html> (no imports needed):
|   - text size  -> <html style="font-size: 112%"> (100% = unset)
|   - motion     -> <html data-appearance-motion="reduced|full">
|                    (absent = follow the OS; ui/motion.js honors it)
|   - haptics    -> <html data-haptics="off"> (absent = on;
|                    ui/haptics.js honors it)
| The settings modal's Appearance section drives window.StructuredAiAppearance.
*/
(function () {
    "use strict";

    var KEY = "structured-ai-appearance";
    var SCALES = [87, 100, 112, 125];
    var MOTIONS = ["system", "reduced", "full"];
    var systemMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)");
    var currentMotion = "system";

    function applyMotion() {
        var reduced = currentMotion === "reduced" || (currentMotion === "system" && systemMotion && systemMotion.matches);
        document.documentElement.setAttribute("data-effective-motion", reduced ? "reduced" : "full");
    }

    function normScale(value) {
        var n = Number(value);
        return SCALES.indexOf(n) === -1 ? 100 : n;
    }

    function normMotion(value) {
        return MOTIONS.indexOf(value) === -1 ? "system" : value;
    }

    function read() {
        var prefs = { textScale: 100, motion: "system", haptics: true };
        var raw = null;
        try {
            raw = window.localStorage.getItem(KEY);
        } catch (error) {
            raw = null;
        }
        if (!raw) return prefs;
        try {
            var parsed = JSON.parse(raw);
            prefs.textScale = normScale(parsed.textScale);
            prefs.motion = normMotion(parsed.motion);
            prefs.haptics = parsed.haptics !== false;
        } catch (error) {
            /* corrupt: defaults stand */
        }
        return prefs;
    }

    function apply(prefs) {
        prefs = prefs || read();
        var el = document.documentElement;
        el.style.fontSize = prefs.textScale === 100 ? "" : prefs.textScale + "%";
        if (prefs.motion === "system") el.removeAttribute("data-appearance-motion");
        else el.setAttribute("data-appearance-motion", prefs.motion);
        currentMotion = prefs.motion;
        applyMotion();
        if (prefs.haptics === false) el.setAttribute("data-haptics", "off");
        else el.removeAttribute("data-haptics");
        return prefs;
    }

    function write(prefs) {
        try {
            window.localStorage.setItem(KEY, JSON.stringify(prefs));
        } catch (error) {
            /* private mode: this page only */
        }
    }

    function set(patch) {
        var prefs = read();
        if (patch) {
            if (patch.textScale !== undefined) prefs.textScale = normScale(patch.textScale);
            if (patch.motion !== undefined) prefs.motion = normMotion(patch.motion);
            if (patch.haptics !== undefined) prefs.haptics = patch.haptics !== false;
            write(prefs);
        }
        return apply(prefs);
    }

    function reset() {
        try {
            window.localStorage.removeItem(KEY);
        } catch (error) {
            /* private mode: nothing stored */
        }
        return apply({ textScale: 100, motion: "system", haptics: true });
    }

    if (systemMotion && systemMotion.addEventListener) systemMotion.addEventListener("change", applyMotion);
    apply(read());

    window.StructuredAiAppearance = {
        key: KEY,
        scales: SCALES.slice(),
        motions: MOTIONS.slice(),
        get: read,
        set: set,
        reset: reset,
        apply: apply
    };
})();