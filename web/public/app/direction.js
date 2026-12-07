/*
| RTL/LTR detection for message text (Persian, Arabic, Hebrew).
|
| A text is right-to-left when it has more right-to-left letters than
| left-to-right ones, so a Persian sentence with an English word or a file
| name stays RTL and an English answer that quotes one Persian word stays
| LTR. Code (fenced blocks and `inline` spans) and links do not vote: they
| are left-to-right whatever language the prose around them is in.
*/

const RTL_TEXT = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;
/* letters only: Arabic-Indic and Persian digits do not vote */
const RTL_LETTERS = /[\u0590-\u05FF\u0600-\u065F\u066A-\u06EF\u06FA-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/gu;
const LTR_LETTERS = /[A-Za-z\u00C0-\u024F\u0370-\u03FF\u0400-\u04FF]/gu;
const NOT_PROSE = /```[\s\S]*?(```|$)|`[^`\n]*`|\b(?:https?|mailto|file):\/\/?\S+/g;


export function containsRtlText(value) {
    return RTL_TEXT.test(String(value ?? ""));
}


/* how many letters of each direction the prose has */
export function letterCounts(value) {

    const prose = String(value ?? "").replace(NOT_PROSE, " ");

    return {
        rtl: (prose.match(RTL_LETTERS) || []).length,
        ltr: (prose.match(LTR_LETTERS) || []).length
    };
}


export function directionOf(value) {

    if (!containsRtlText(value)) return "ltr";

    const { rtl, ltr } = letterCounts(value);

    return rtl > ltr ? "rtl" : "ltr";
}


/* a text box follows what is typed in it; call again after setting its value */
export function syncDirection(field) {

    if (!field) return;

    const dir = directionOf(field.value);

    if (field.getAttribute("dir") !== dir) field.setAttribute("dir", dir);
}


export function followDirection(field) {

    if (!field) return;

    field.addEventListener("input", () => syncDirection(field));
    syncDirection(field);
}
