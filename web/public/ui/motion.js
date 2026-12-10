/*
|--------------------------------------------------------------------------
| Motion helpers (UI-0.4)
|--------------------------------------------------------------------------
|
| View Transitions where the browser has them, a plain synchronous update
| where it does not (or where the operator asked for reduced motion).
| Callers await `result.finished`; both paths provide it.
|--------------------------------------------------------------------------
*/

export function prefersReducedMotion() {
    try {
        /* G6-6: an explicit Appearance choice wins over the OS. */
        if (typeof document !== "undefined" && document.documentElement) {
            const override = document.documentElement.getAttribute("data-appearance-motion");
            if (override === "reduced") return true;
            if (override === "full") return false;
        }
        return Boolean(
            typeof matchMedia === "function" &&
            matchMedia("(prefers-reduced-motion: reduce)").matches
        );
    } catch {
        return false;
    }
}

export function withViewTransition(update) {

    if (
        !prefersReducedMotion() &&
        typeof document.startViewTransition === "function"
    ) {
        return document.startViewTransition(update);
    }

    let settle;
    const finished = new Promise(resolve => { settle = resolve; });

    Promise.resolve()
        .then(update)
        .catch(() => { /* the caller owns update errors */ })
        .then(() => settle());

    return { finished };
}
