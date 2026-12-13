"use strict";

const { readBody } = require("../RequestBody");
const { sendJson } = require("../Response");

module.exports = async function RunBudgetRoutes({ runtime }, { pathname, req, res, requireAdmin }) {
    if (pathname === "/api/runs/extend-budget" && req.method === "POST") {
        if (requireAdmin()) return true;

        let body;
        try {
            body = await readBody(req, { maxBytes: 4096 });
        } catch (error) {
            sendJson(res, 400, { error: error.message });
            return true;
        }
        if (typeof body?.run_id !== "string" || !body.run_id || body.run_id.length > 200) {
            sendJson(res, 400, { error: "A valid run_id is required." });
            return true;
        }
        const result = runtime.extendRunBudget(body.run_id);
        if (result.status === 200) {
            sendJson(res, 200, { run_id: body.run_id, deadline_at_ms: result.deadline_at_ms });
        } else {
            sendJson(res, result.status, { error: result.status === 404 ? "Unknown run." : "The run is no longer extendable." });
        }
        return true;
    }

    return false;
};
