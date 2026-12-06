/*
|--------------------------------------------------------------------------
| Haptics (UI-0.4)
|--------------------------------------------------------------------------
|
| Thin wrapper over navigator.vibrate: a no-op everywhere the API is
| missing, so callers never guard.
|--------------------------------------------------------------------------
*/

export const HAPTIC = {
    tap: 10,
    select: 5,
    success: [10, 40, 20],
    warn: [30, 40, 30]
};

export function vibrate(pattern) {
    try {
        if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
            navigator.vibrate(pattern);
        }
    } catch {
        /* unsupported or denied */
    }
}
