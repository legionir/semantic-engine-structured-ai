"use strict";

const { randomBytes } = require("node:crypto");
const { performance } = require("node:perf_hooks");
const { ContractError } = require("./Contracts");

const TTL_MS = 90_000;
const MAX_PENDING = 512;
const PER_OWNER = 8;
const validHandle = /^[A-Za-z0-9_-]{32}$/;
const stale = () => new ContractError("OS_CREATOR_REVIEW", "This review is missing, used, expired, or no longer matches. Preview it again.");
const full = () => new ContractError("OS_CREATOR_REVIEW_LIMIT", "Too many pending reviews. Wait for an old review to expire, then try again.");

// Only a bounded, short-lived digest and its verified owner are retained.
// The handle confirms preparation on this service instance, not authorship,
// an identity credential, or proof that someone actually approved the screen.
function creatorReviews(clock = () => performance.now()) {
    if (typeof clock !== "function") throw new TypeError("A trusted review clock is required.");
    const pending = new Map();
    function sweep() {
        const now = clock();
        if (!Number.isFinite(now) || now < 0) throw stale();
        for (const [id, row] of pending) {
            if (row.expiry <= now) pending.delete(id);
        }
        return now;
    }
    return {
        issue(owner, action, binding) {
            const now = sweep();
            if (pending.size >= MAX_PENDING) throw full();
            let count = 0;
            for (const row of pending.values()) if (row.owner === owner) count++;
            if (count >= PER_OWNER) throw full();
            let id;
            do { id = randomBytes(24).toString("base64url"); } while (pending.has(id));
            pending.set(id, { owner, action, binding, expiry: now + TTL_MS });
            return id;
        },
        take(id, owner, action, binding) {
            sweep();
            const row = typeof id === "string" && id.length === 32 && validHandle.test(id) ? pending.get(id) : null;
            if (!row || row.owner !== owner || row.action !== action || row.binding !== binding) throw stale();
            pending.delete(id);
        }
    };
}

module.exports = { creatorReviews };
