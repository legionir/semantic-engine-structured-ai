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

{
    const filled = { ...base, plan_step_id: undefined };
    assert.equal(Guard.validate([filled], summary), true);
    assert.equal(filled.plan_step_id, "P2.2", "single open step for the owner is filled in");
}

assert.throws(
    () => Guard.validate([{ ...base, plan_step_id: "P2.3" }], summary),
    /not an open step assigned to "implementation"\. Open steps for "implementation": "P2\.2"/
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

{
    const late = { id: "late-task", agent: "late_owner", acceptance_criteria: ["The final assigned step is completed"] };
    assert.equal(Guard.validate([late], largePlan), true);
    assert.equal(late.plan_step_id, "P3.14");
}

assert.throws(
    () => Guard.validate([{
        id: "many-task",
        agent: "implementation",
        acceptance_criteria: ["Done"]
    }], largePlan),
    /must include plan_step_id[\s\S]*Open steps for "implementation": "P3\.1", "P3\.2"/
);

{
    const stringCriteria = { ...base, acceptance_criteria: "  Parser handles empty input  " };
    assert.equal(Guard.validate([stringCriteria], summary), true);
    assert.deepEqual(stringCriteria.acceptance_criteria, ["Parser handles empty input"]);

    const messy = { ...base, acceptance_criteria: [" Tests pass ", "", 7, null, "  "] };
    assert.equal(Guard.validate([messy], summary), true);
    assert.deepEqual(messy.acceptance_criteria, ["Tests pass"]);
}

const titledPlan = {
    exists: true,
    phases: [{
        id: "P4",
        steps: [
            { id: "P4.1", title: "Add the input parser", agent: "implementation", status: "pending" },
            { id: "P4.2", title: "Write docs", agent: "docs", status: "in_progress", done_when: ["README documents the parser"] },
            { id: "P4.3", title: "Done step", agent: "testing", status: "done" }
        ]
    }]
};

{
    const derived = { id: "parse", agent: "implementation", acceptance_criteria: ["", "  "] };
    assert.equal(Guard.validate([derived], titledPlan), true);
    assert.equal(derived.plan_step_id, "P4.1");
    assert.deepEqual(derived.acceptance_criteria, ['Plan step "P4.1" is complete: Add the input parser']);

    const fromField = { id: "docs", agent: "docs" };
    assert.equal(Guard.validate([fromField], titledPlan), true);
    assert.deepEqual(fromField.acceptance_criteria, ["README documents the parser"]);
}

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



console.log("16/16 delegation plan guard checks passed");
