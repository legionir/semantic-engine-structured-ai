/*
|--------------------------------------------------------------------------
| Pressable (UI-0.4)
|--------------------------------------------------------------------------
|
| A pressed state plus a light haptic tap for any element acting as a
| button (list rows, chips, cards). Real `<button>`s get the visual state
| for free; this adds the touch feedback native controls have.
|
| The tap is felt on activation (`click`), not on `pointerdown`: a finger
| that lands on a row to start scrolling the list must not buzz, and a
| keyboard Enter/Space activation gets the same feedback as a touch.
| Returns the element; `el.disposePressable()` removes the listeners.
|--------------------------------------------------------------------------
*/

import { HAPTIC, vibrate } from "./haptics.js";

export function pressable(el, { pattern = HAPTIC.tap } = {}) {

    el.classList.add("s-pressable");

    const press = () => el.classList.add("is-pressed");
    const release = () => el.classList.remove("is-pressed");
    const activate = () => vibrate(pattern);
    const releases = ["pointerup", "pointerleave", "pointercancel"];

    el.addEventListener("pointerdown", press);
    for (const type of releases) el.addEventListener(type, release);
    el.addEventListener("click", activate);

    el.disposePressable = () => {
        el.removeEventListener("pointerdown", press);
        for (const type of releases) el.removeEventListener(type, release);
        el.removeEventListener("click", activate);
        el.classList.remove("s-pressable", "is-pressed");
    };

    return el;
}
