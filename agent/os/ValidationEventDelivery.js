"use strict";

const { ContractError } = require("./Contracts");
const { readForDisplay } = require("./TaskStore");

const MAX_LOCAL_LISTENERS = 8;
const eventIdPattern = /^valevt1\.[a-f0-9]{64}(?![\s\S])/;

// Explicit, trusted Core-side observation only. Never called on worker or
// admission paths. No replay of the Task, storage mutation, or automatic retry.
async function deliverCommitted(root, taskId, eventId, listeners) {
    if (typeof taskId !== "string" || typeof eventId !== "string" || !eventIdPattern.test(eventId) ||
        !Array.isArray(listeners) || !listeners.length || listeners.length > MAX_LOCAL_LISTENERS || [...listeners].some(listener => typeof listener !== "function")) {
        throw new ContractError("OS_VALIDATION_EVENT_INPUT", "Select one committed validation event and local readers.");
    }
    const readers = [...listeners];
    const { tasks } = await readForDisplay(root);
    const event = tasks.find(row => row.id === taskId)?.validationEvents?.find(entry => entry.id === eventId);
    if (!event) throw new ContractError("OS_VALIDATION_EVENT_NOT_FOUND", "No matching committed validation event exists in this store.");
    const redacted = Object.freeze({ ...event });
    return Promise.all(readers.map(async reader => {
        try { await reader(redacted); return true; }
        catch { return false; }
    }));
}

module.exports = { deliverCommitted };
