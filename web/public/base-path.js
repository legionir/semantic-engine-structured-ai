/*
|--------------------------------------------------------------------------
| Console under a proxy sub-path (CONSOLE_BASE_PATH)
|--------------------------------------------------------------------------
|
| The server adds <meta name="base-path" content="/ai"> and this script,
| first in <head>, only to a page served under a sub-path; the page's own
| root-relative links are already prefixed. The scripts keep using
| root-relative URLs (/api/state, /console, ...); this adds the prefix
| where they leave the page: fetch, EventSource, WebSocket, window.open,
| history entries, and links followed from the page. A URL that already
| carries the prefix, or is absolute, is left alone.
|
| Without the marker nothing is changed.
*/
(function () {
    "use strict";

    var meta = document.querySelector('meta[name="base-path"]');
    var base = meta ? String(meta.getAttribute("content") || "").replace(/\/+$/, "") : "";

    window.__structuredAiBasePath = base;

    if (!base) return;

    function prefixed(url) {
        if (typeof url !== "string" || url.charAt(0) !== "/" || url.charAt(1) === "/") return url;
        if (url === base || url.indexOf(base + "/") === 0 || url.indexOf(base + "?") === 0) return url;
        return base + url;
    }

    window.StructuredAiBasePath = { base: base, prefixed: prefixed };

    var nativeFetch = window.fetch;
    if (typeof nativeFetch === "function") {
        window.fetch = function (input, init) {
            return nativeFetch.call(this, typeof input === "string" ? prefixed(input) : input, init);
        };
    }

    ["EventSource", "WebSocket"].forEach(function (name) {
        var Native = window[name];
        if (typeof Native !== "function") return;
        var Wrapped = function (url, options) {
            var target = String(url);
            if (name === "WebSocket" && target.charAt(0) === "/" && target.charAt(1) !== "/") {
                target = (location.protocol === "https:" ? "wss://" : "ws://") + location.host + prefixed(target);
            }
            return options === undefined ? new Native(prefixed(target)) : new Native(prefixed(target), options);
        };
        Wrapped.prototype = Native.prototype;
        ["CONNECTING", "OPEN", "CLOSING", "CLOSED"].forEach(function (key) {
            if (key in Native) Wrapped[key] = Native[key];
        });
        window[name] = Wrapped;
    });

    var nativeOpen = window.open;
    if (typeof nativeOpen === "function") {
        window.open = function (url, target, features) {
            return nativeOpen.call(window, prefixed(url), target, features);
        };
    }

    ["pushState", "replaceState"].forEach(function (method) {
        var native = history[method];
        if (typeof native !== "function") return;
        history[method] = function (state, title, url) {
            return arguments.length > 2 ? native.call(history, state, title, prefixed(url)) : native.apply(history, arguments);
        };
    });

    /* links the scripts render (/console, a download, a project) get the
       prefix just before they are followed, opened in a tab or copied */
    function fixLink(event) {
        var node = event.target;
        while (node && node.nodeType === 1 && node.tagName !== "A") node = node.parentNode;
        if (!node || node.tagName !== "A") return;
        var href = node.getAttribute("href");
        var fixed = prefixed(href);
        if (fixed !== href) node.setAttribute("href", fixed);
    }

    ["click", "auxclick", "contextmenu"].forEach(function (type) {
        document.addEventListener(type, fixLink, true);
    });
})();
