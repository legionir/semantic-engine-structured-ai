"use strict";

// Unmounted read broker. The future launcher must own `current`, `readOwn`
// and `audit`. Nothing in this module issues or trusts a caller's principal.
const { decideAppOwnedRead } = require("./AppOwnedReadPolicy");
const wireLimit = 64 * 1024;
const maxPending = 8;
const holdMs = 1000;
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

    async function prepare(request, transportContext) {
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
        if (!same(first, inspect(stable, transportContext))) { bytes?.fill(0); return withhold(); }
        const outcome = bytes ? "read" : "missing";
        // This records that a prepared read reached the final check, never
        // that content was delivered. Audit failure withholds even absence.
        if (!await auditDecision("release-check", outcome)) { bytes?.fill(0); return deny(); }
        if (!same(first, inspect(stable, transportContext))) { bytes?.fill(0); return withhold(); }
        return { first, stable, outcome, bytes };
    }

    const stillCurrent = (prepared, context) => same(prepared.first, inspect(prepared.stable, context));
    const reply = ({ outcome, bytes }) => bytes ? { outcome, bytes } : { outcome };

    async function read(request, transportContext) {
        const prepared = await prepare(request, transportContext);
        if (!prepared.first) return reply(prepared);
        if (!stillCurrent(prepared, transportContext)) {
            prepared.bytes?.fill(0);
            return withhold();
        }
        // Fixture-only legacy return. The eventual IPC cannot assume a
        // Promise result is still authorized when the recipient pulls it.
        return reply(prepared);
    }

    const staged = new Map();
    let reserved = 0;

    // Private co-located transport candidate. None of the fields from
    // `prepared` or from the trusted context goes to callers as a ticket.
    // Do not serialize or dispatch a ticket across IPC.
    async function stageReply(request, context) {
        if (reserved >= maxPending) return deny();
        reserved++;
        let installed = false;
        try {
            const prepared = await prepare(request, context);
            if (!prepared.first) return reply(prepared);
            if (!stillCurrent(prepared, context)) {
                prepared.bytes?.fill(0);
                return withhold();
            }
            const ticket = Object.freeze({});
            const expiry = performance.now() + holdMs;
            const abort = () => remove(ticket, false);
            const timer = setTimeout(abort, holdMs);
            timer.unref();
            staged.set(ticket, { context, prepared, expiry, abort, timer });
            installed = true;
            prepared.first.signal.addEventListener("abort", abort, { once: true });
            if (prepared.first.signal.aborted) { abort(); return deny(); }
            return { outcome: "prepared", ticket };
        } finally {
            if (!installed) reserved--;
        }
    }

    function remove(ticket, keepBytes) {
        const entry = staged.get(ticket);
        if (!entry) return;
        staged.delete(ticket);
        reserved--;
        clearTimeout(entry.timer);
        entry.prepared.first.signal.removeEventListener("abort", entry.abort);
        if (!keepBytes) entry.prepared.bytes?.fill(0);
    }

    // No await or outbound transport call. The same current-authorization
    // lookup gates the one-shot handoff; forwarding after this point is
    // outside the contract. A different context cannot use or burn a ticket.
    function takeReply(ticket, context) {
        const entry = staged.get(ticket);
        if (!entry || entry.context !== context) return deny();
        // Consume before the trusted resolver runs so a reentrant readback
        // cannot observe the same ticket again.
        remove(ticket, true);
        if (performance.now() < entry.expiry && stillCurrent(entry.prepared, context) && performance.now() < entry.expiry) return reply(entry.prepared);
        entry.prepared.bytes?.fill(0);
        return deny();
    }

    return { read, stageReply, takeReply };
}

module.exports = { createAppReadBroker };
