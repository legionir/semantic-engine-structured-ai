/*
|--------------------------------------------------------------------------
| Status chip (F0-3 / P11)
|--------------------------------------------------------------------------
|
| A run's, a server's or a project's state in one compact chip: a dot in
| the state's tone and its word. Unknown states read neutral, never as ok.
|--------------------------------------------------------------------------
*/

export const STATUS_TONES = Object.freeze({
    running: "accent",
    queued: "accent",
    ok: "ok",
    done: "ok",
    completed: "ok",
    degraded: "warn",
    waiting: "warn",
    cancelled: "warn",
    stopped: "warn",
    failed: "bad",
    down: "bad",
    error: "bad"
});


export function statusTone(status) {

    return STATUS_TONES[String(status || "").toLowerCase()] || "neutral";
}


export function statusChip({ status, label } = {}) {

    const tone = statusTone(status);
    const chip = document.createElement("span");
    chip.className = `s-chip s-status s-status--${tone}`;
    chip.dataset.status = String(status || "unknown");

    const dot = document.createElement("span");
    dot.className = "s-status-dot";
    dot.setAttribute("aria-hidden", "true");

    const word = document.createElement("span");
    word.textContent = label || String(status || "unknown");

    chip.append(dot, word);

    return chip;
}
