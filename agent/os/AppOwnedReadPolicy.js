"use strict";

// Unmounted decision model for the first App-private read. There is no
// product caller, principal issuer, grant store, audit sink or file adapter.
const APP_OWNED_READ = "os.storage.app.read";
const installBinding = ["catalogId", "installationId", "projectId"];
const revisionBinding = [...installBinding, "lifecycleId", "manifestDigest"];
const rootBinding = ["rootId", "rootGeneration"];
const token = (value) => typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}(?![\s\S])/.test(value);
const digest = (value) => typeof value === "string" && /^[a-f0-9]{64}(?![\s\S])/.test(value);
// A logical item is not a pathname. A future contained adapter must decide
// how to resolve an approved item on an isolated supported target.
const item = (value) => typeof value === "string" && /^[a-z][a-z0-9_-]{0,47}(?:\.[a-z0-9]{1,12})?(?![\s\S])/.test(value);
const exact = (value, keys) => value && Object.getPrototypeOf(value) === Object.prototype &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const same = (first, second, keys) => keys.every(key => first[key] === second[key]);
const wellBound = value => installBinding.every(key => token(value[key])) && token(value.lifecycleId) && digest(value.manifestDigest);
const result = (decision, reason, capability = APP_OWNED_READ) => ({ policyVersion: 1, capability, decision, reason });

// `facts` are separate from the request. Only a future trusted adapter can
// assemble them from the same checked launch, installation and root state.
// Matching a plain object is not proof of authority. This return value is
// diagnostic, not an executable permission or a read receipt.
function decideAppOwnedRead(request, facts) {
    if (!exact(request, ["capability", "item"]) || request.capability !== APP_OWNED_READ || !item(request.item)) {
        return result("deny", "unsupported-request", null);
    }
    if (!exact(facts, ["principal", "installation", "root", "storedDecision"])) return result("deny", "unverified-launch");
    const { principal, installation, root, storedDecision } = facts;
    if (!exact(principal, [...revisionBinding, ...rootBinding, "launchId", "active"]) || !wellBound(principal) || !token(principal.launchId) || principal.active !== true ||
        !exact(installation, [...revisionBinding, "enabled", "declaredCapability"]) || !wellBound(installation) || installation.enabled !== true ||
        installation.declaredCapability !== APP_OWNED_READ || !same(principal, installation, revisionBinding)) {
        return result("deny", "unverified-launch");
    }
    if (!exact(root, [...installBinding, ...rootBinding, "kind"]) || root.kind !== "app-private" ||
        !same(principal, root, [...installBinding, ...rootBinding]) || !rootBinding.every(key => token(root[key]))) {
        return result("deny", "unverified-root");
    }
    if (!exact(storedDecision, [...revisionBinding, ...rootBinding, "launchId", "capability", "state"]) ||
        !same(principal, storedDecision, [...revisionBinding, "launchId"]) || !same(root, storedDecision, rootBinding) ||
        storedDecision.capability !== APP_OWNED_READ) return result("deny", "no-exact-decision");
    if (storedDecision.state === "pending") return result("approval-required", "exact-review-pending");
    if (storedDecision.state !== "allow") return result("deny", "not-authorized");
    return result("allow", "exact-read-only-match");
}

module.exports = { APP_OWNED_READ, decideAppOwnedRead, isAppOwnedReadLabel: item };
