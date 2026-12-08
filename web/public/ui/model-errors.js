/*
|--------------------------------------------------------------------------
| Model-list failures (C3-3 / G6-2 / B5 / U5)
|--------------------------------------------------------------------------
|
| The server classifies a failed model-list load (ModelCatalog
| catalogErrorKind) and sends the kind with the message. Both pickers —
| the console's and Home's — say the same thing for the same kind: the
| provider's own message, then what to do about it.
|--------------------------------------------------------------------------
*/

export function modelErrorHint(kind) {

    switch (kind) {
        case "auth": return "The provider refused the API key — check it in LLM Settings → Providers.";
        case "not_found": return "The endpoint has no model list at this URL — check the base URL.";
        case "rate_limited": return "The provider is rate limiting requests — retry in a moment.";
        case "upstream": return "The provider had an error — retry in a moment.";
        case "bad_response": return "The endpoint did not answer with a model list — check the base URL.";
        case "unreachable": return "The endpoint could not be reached — check the base URL and the network.";
        default: return "";
    }
}


/* "Could not load models: <message>. <hint>" */
export function modelErrorText(message, kind, lead = "Could not load models") {

    const text = String(message || "unknown error").replace(/\.+$/, "");
    const hint = modelErrorHint(kind);

    return `${lead}: ${text}.${hint ? ` ${hint}` : ""}`;
}
