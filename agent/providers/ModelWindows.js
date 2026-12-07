"use strict";

/*
| Context windows learned from a model server at run time (plan I4): the
| Ollama adapter reads a model's context_length from /api/show, sends it as
| num_ctx and records it here, so the context manager compacts against the
| same window the server really uses. A configured CONTEXT_WINDOW_TOKENS
| (or ENDPOINT_<ROLE>_CONTEXT_TOKENS) always wins over a learned value.
*/

const windows = new Map();


function remember(model, tokens) {

    const value = Math.floor(Number(tokens));

    if (!model || !(value > 0)) {
        return;
    }

    windows.set(String(model), value);
}


function windowOf(model) {

    return windows.get(String(model || "")) || 0;
}


function clear() {

    windows.clear();
}


module.exports = { remember, windowOf, clear };
