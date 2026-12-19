"use strict";

// Unmounted read broker. The future launcher must own `current`, `readOwn`
// and `audit`. Nothing in this module issues or trusts a caller's principal.
const { decideAppOwnedRead } = require("./AppOwnedReadPolicy");
const wireLimit = 64 * 1024;
const fenceFields = ["catalogId", "installationId", "projectId", "lifecycleId", "manifestDigest", "rootId", "rootGeneration", "launchId"];
const deny = () => ({ outcome: "denied" });

function exactFence(verified) {
    return fenceFields.map(key => verified.facts.principal[key]);
}

function createAppReadBroker({ current, readOwn, audit }) {
    if (![current, readOwn, audit].every(fn => typeof fn === "function")) throw new TypeError("Trusted App read adapters are required.");

    const auditDecision = async (phase, outcome) => {
        try { return await audit({ version: 1, operation: "app-owned-read", phase, outcome }) === true; }
        catch { return false; }
    };

    function inspect(request, transportContext) {
        try {
            // Authority is looked up from a server-owned transport context on
            // each check, not accepted from the read request. The launcher must
            // synchronously reflect revocations and lifecycle/root changes.
            const verified = current(transportContext);
            const verdict = decideAppOwnedRead(request, verified?.facts);
            if (verdict.decision !== "allow") return { verdict };
            if (!(verified.signal instanceof AbortSignal) || verified.signal.aborted || !verified.reader) return {};
            return { verdict, signal: verified.signal, reader: verified.reader, fence: exactFence(verified) };
        } catch { return {}; }
    }

    function same(initial, again) {
        return Boolean(again.signal && !again.signal.aborted && initial.signal === again.signal && initial.reader === again.reader &&
            initial.fence.every((value, index) => value === again.fence[index]));
    }

    async function withhold() {
        await auditDecision("release-check", "withheld");
        return deny();
    }

    async function read(request, transportContext) {
        const first = inspect(request, transportContext);
        const verdict = first.signal ? "allow" : first.verdict?.decision === "approval-required" ? "approval-required" : "denied";
        // Freeze the validated wire request before yielding to the audit sink.
        const stable = first.signal ? { capability: request.capability, item: request.item } : null;
        if (!await auditDecision("admission", verdict)) return deny();
        if (!first.signal) return { outcome: verdict };
        if (!same(first, inspect(stable, transportContext))) return withhold();

        let answer;
        try {
            // readOwn must bind this opaque handle to a verified root, limit
            // time and resources, and kill its child on signal/timeout.
            answer = await readOwn(first.reader, stable.item, first.signal);
        } catch { return withhold(); }
        let bytes;
        if (answer?.outcome === "read" && Buffer.isBuffer(answer.bytes) && answer.bytes.length <= wireLimit) bytes = Buffer.from(answer.bytes);
        else if (answer?.outcome !== "missing") return withhold();
        if (!same(first, inspect(stable, transportContext))) return withhold();
        const outcome = bytes ? "read" : "missing";
        // This records that a prepared read reached the final check, never
        // that content was delivered. Audit failure withholds even absence.
        if (!await auditDecision("release-check", outcome)) return deny();
        if (!same(first, inspect(stable, transportContext))) return withhold();
        // No async work between the last check and this return. Future IPC
        // must put actual delivery under the same issuer-owned boundary.
        return bytes ? { outcome, bytes } : { outcome };
    }

    return { read };
}

module.exports = { createAppReadBroker };
