/*
|--------------------------------------------------------------------------
| Field (F0-3 / P10)
|--------------------------------------------------------------------------
|
| A labelled input: the label above, a 48px input, a hint or an error
| below (the error wins and is announced). A password field carries a
| Show / Hide button. The input is described by the hint or error.
|--------------------------------------------------------------------------
*/

let counter = 0;


export function field({ label, name, type = "text", value = "", hint, error, autocomplete, onInput } = {}) {

    const id = `s-field-${name || "input"}-${++counter}`;
    const wrap = document.createElement("div");
    wrap.className = "s-field";

    const caption = document.createElement("label");
    caption.className = "s-field-label";
    caption.htmlFor = id;
    caption.textContent = label || "";

    const row = document.createElement("div");
    row.className = "s-field-row";

    const input = document.createElement("input");
    input.className = "s-field-input";
    input.id = id;
    input.type = type;
    if (name) input.name = name;
    if (autocomplete) input.autocomplete = autocomplete;
    input.value = value;
    if (onInput) input.addEventListener("input", () => onInput(input.value));
    row.append(input);

    if (type === "password") {
        const toggle = document.createElement("button");
        toggle.type = "button";
        toggle.className = "s-field-toggle";
        toggle.textContent = "Show";
        toggle.setAttribute("aria-pressed", "false");
        toggle.addEventListener("click", () => {
            const shown = input.type === "password";
            input.type = shown ? "text" : "password";
            toggle.textContent = shown ? "Hide" : "Show";
            toggle.setAttribute("aria-pressed", String(shown));
        });
        row.append(toggle);
    }

    const note = document.createElement("p");
    note.className = "s-field-note";
    note.id = `${id}-note`;

    wrap.append(caption, row, note);

    const setError = message => {
        note.textContent = message || hint || "";
        note.classList.toggle("is-error", Boolean(message));
        note.setAttribute("role", message ? "alert" : "none");
        note.hidden = !note.textContent;
        input.setAttribute("aria-invalid", String(Boolean(message)));
        if (note.textContent) input.setAttribute("aria-describedby", note.id);
        else input.removeAttribute("aria-describedby");
    };

    setError(error);

    return { element: wrap, input, setError };
}
