/*
|--------------------------------------------------------------------------
| Lazy views (console load optimisation)
|--------------------------------------------------------------------------
|
| The console page is served without a bundler, so every module its entry
| imports statically is one more request before the first paint. A view
| that only a click opens (a dialog, a page, a sheet) is therefore loaded
| on that first click: lazy(() => import(url of x.js), "openX") stands for
| x.js's openX until then. The module is fetched once; the call waits for
| it, then runs with the same arguments and returns what openX returns.
| A load that fails (the connection dropped) says so with a Retry, and the
| next call tries the fetch again.
|
| The contract (which modules stay out of the first paint, and that the
| page preloads exactly the rest) is pinned by test/web/console-load.test.js.
|--------------------------------------------------------------------------
*/

import { notify, isNetworkError } from "../ui/notify.js";


/* every lazy view's loader, for loadAll */
const registered = new Set();


export function lazy(load, name) {

    let pending = null;

    const loaded = () => {
        pending = pending || load().catch(error => {
            /* forget the failed fetch so the next call tries again */
            pending = null;
            throw error;
        });
        return pending;
    };

    const call = (...args) => loaded().then(
        module => module[name](...args),
        error => {
            notify(`This view did not load: ${error.message || "network error"}`, {
                retry: isNetworkError(error) ? () => call(...args) : null
            });
        }
    );

    registered.add(loaded);

    return call;
}


/*
| Every lazy view registered so far, loaded now. Nothing in the console
| calls it; the UI test harness does, once the console has started, so a
| scenario that clicks a button finds the view's module already loaded
| (as a browser that has been open a while would).
*/
export function loadAll() {

    return Promise.all([...registered].map(loaded => loaded()));
}
