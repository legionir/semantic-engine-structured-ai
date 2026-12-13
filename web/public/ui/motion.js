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
        /* Read the same effective preference used by CSS. */
        const effective = globalThis.document?.documentElement?.getAttribute("data-effective-motion");
        if (effective) return effective === "reduced";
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
