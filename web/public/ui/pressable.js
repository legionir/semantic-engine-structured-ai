/*
|--------------------------------------------------------------------------
| Pressable (UI-0.4)
|--------------------------------------------------------------------------
|
| A pressed state plus a light haptic tap for any element acting as a
| button (list rows, chips, cards). Real `<button>`s get the visual state
| for free; this adds the touch feedback native controls have.
|--------------------------------------------------------------------------
*/

import { HAPTIC, vibrate } from "./haptics.js";

export function pressable(el, { pattern = HAPTIC.tap } = {}) {

    el.classList.add("s-pressable");

    el.addEventListener("pointerdown", () => {
        el.classList.add("is-pressed");
        vibrate(pattern);
    });

    for (const type of ["pointerup", "pointerleave", "pointercancel"]) {
        el.addEventListener(type, () => el.classList.remove("is-pressed"));
    }

    return el;
}
