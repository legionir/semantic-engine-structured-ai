"use strict";

/*
|--------------------------------------------------------------------------
| Process warnings (R33)
|--------------------------------------------------------------------------
|
| Some libraries (undici's EnvHttpProxyAgent, for one) emit the same
| experimental warning on every construction, several times per boot, and
| Node prints each one to stderr. emitWarning is deduplicated here, so a
| warning with the same name and message reaches the printer only once
| per process and the log stays readable.
|--------------------------------------------------------------------------
*/

const seen = new Set();

let installed = false;


function keyOf(warning, options) {

    const message = warning instanceof Error ? warning.message : String(warning);

    const name =
        (options && options.type) ||
        (warning instanceof Error ? warning.name : "Warning");

    return `${name}: ${message}`;
}


function install() {

    if (installed) {
        return;
    }

    installed = true;

    const original = process.emitWarning.bind(process);

    process.emitWarning = function (warning, options, ...rest) {

        const opts =
            options && typeof options === "object"
                ? options
                : (typeof options === "string" ? { type: options } : null);

        const key = keyOf(warning, opts);

        if (seen.has(key)) {
            return;
        }

        seen.add(key);

        return original(warning, options, ...rest);
    };
}


module.exports = { install };
