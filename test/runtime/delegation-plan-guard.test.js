"use strict";

const assert = require("assert");
const Guard = require("../../agent/runtime/DelegationPlanGuard");

const summary = {
    exists: true,
    assigned_open_steps: [
        { id: "P2.2", agent: "implementation", status: "pending" },
        { id: "P2.3", agent: "testing", status: "pending" }
    ]
};

const base = {
    id: "build",
    agent: "implementation",
    plan_step_id: "P2.2",
    acceptance_criteria: ["Source changes are complete", "Relevant tests pass"]
};

assert.equal(Guard.validate([base], summary), true);
assert.equal(Guard.validate([{ ...base, agent: "code_analysis" }], summary), true);

assert.throws(
    () => Guard.validate([{ ...base, plan_step_id: undefined }], summary),
    /must include plan_step_id/
);

assert.throws(
    () => Guard.validate([{ ...base, plan_step_id: "P2.3" }], summary),
    /not an open step assigned/
);

assert.throws(
    () => Guard.validate([{ ...base, acceptance_criteria: [] }], summary),
    /acceptance_criteria/
);

assert.equal(Guard.validate([base], { exists: false, assigned_open_steps: [] }), true);

const largePlan = {
    exists: true,
    assigned_open_steps: summary.assigned_open_steps,
    phases: [{
        id: "P3",
        steps: Array.from({ length: 14 }, (_, index) => ({
            id: `P3.${index + 1}`,
            agent: index === 13 ? "late_owner" : "implementation",
            status: "pending"
        }))
    }]
};

assert.equal(
    Guard.validate([{
        id: "late-task",
        agent: "late_owner",
        plan_step_id: "P3.14",
        acceptance_criteria: ["The final assigned step is completed"]
    }], largePlan),
    true
);

assert.throws(
    () => Guard.validate([{
        id: "late-task",
        agent: "late_owner",
        acceptance_criteria: ["The final assigned step is completed"]
    }], largePlan),
    /must include plan_step_id/
);

assert.equal(
    Guard.childTask("Implement the parser", "P3.14", ["Parser handles empty input", "Tests pass"]),
    "Implement the parser\n\nOwned plan step: P3.14\n\nAcceptance criteria:\n- Parser handles empty input\n- Tests pass"
);

assert.equal(Guard.childTask("Implement the parser", null, []), "Implement the parser");

assert.equal(Guard.validate([{
    id: "unassigned-task",
    agent: "general_agent",
    plan_step_id: null,
    acceptance_criteria: null
}], { exists: true, assigned_open_steps: [] }), true);



console.log("11/11 delegation plan guard checks passed");
