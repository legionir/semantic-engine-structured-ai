"use strict";

function validate(delegations, planSummary, modelResponseError) {

    const items = delegations || [];
    const assigned = Array.isArray(planSummary?.phases)
        ? planSummary.phases.flatMap(phase =>
            (Array.isArray(phase.steps) ? phase.steps : [])
                .filter(step =>
                    ["pending", "in_progress"].includes(step.status) &&
                    typeof step.agent === "string" &&
                    step.agent !== ""
                )
                .map(step => ({ ...step, phase_id: phase.id }))
        )
        : Array.isArray(planSummary?.assigned_open_steps)
            ? planSummary.assigned_open_steps
            : [];

    const fail = message => {
        throw typeof modelResponseError === "function"
            ? modelResponseError(message, "INVALID_DELEGATION", { reason: "plan_step_assignment" })
            : new Error(message);
    };

    for (const delegation of items) {
        if (
            delegation.plan_step_id !== undefined && delegation.plan_step_id !== null &&
            (typeof delegation.plan_step_id !== "string" || delegation.plan_step_id.trim() === "")
        ) {
            fail("delegation.plan_step_id must be a non-empty string when provided.");
        }
        if (
            delegation.acceptance_criteria !== undefined && delegation.acceptance_criteria !== null &&
            (
                !Array.isArray(delegation.acceptance_criteria) ||
                delegation.acceptance_criteria.length === 0 ||
                delegation.acceptance_criteria.some(value => typeof value !== "string" || value.trim() === "")
            )
        ) {
            fail("delegation.acceptance_criteria must be a non-empty array of non-empty strings when provided.");
        }
    }

    if (!planSummary?.exists || assigned.length === 0) {
        return true;
    }

    for (const delegation of items) {

        const owner = delegation.agent || delegation.persona;
        const assignedToOwner = assigned.filter(step => step.agent === owner);

        if (assignedToOwner.length === 0) {
            continue;
        }

        if (typeof delegation.plan_step_id !== "string" || delegation.plan_step_id.trim() === "") {
            fail(`Delegation "${delegation.id}" to "${owner}" must include plan_step_id for an assigned open plan step.`);
        }

        const step = assignedToOwner.find(item => item.id === delegation.plan_step_id);

        if (!step) {
            fail(`Plan step "${delegation.plan_step_id}" is not an open step assigned to "${owner}".`);
        }

        if (
            !Array.isArray(delegation.acceptance_criteria) ||
            delegation.acceptance_criteria.length === 0 ||
            delegation.acceptance_criteria.some(value => typeof value !== "string" || value.trim() === "")
        ) {
            fail(`Delegation "${delegation.id}" must include acceptance_criteria for plan step "${step.id}".`);
        }
    }

    return true;
}

function childTask(task, planStepId, acceptanceCriteria) {

    const criteria = Array.isArray(acceptanceCriteria)
        ? acceptanceCriteria.filter(value => typeof value === "string" && value.trim() !== "")
        : [];

    const ownership = typeof planStepId === "string" && planStepId.trim() !== ""
        ? `Owned plan step: ${planStepId.trim()}`
        : "";
    const requirements = [];
    if (ownership) requirements.push(ownership);
    if (criteria.length > 0) requirements.push(`Acceptance criteria:\n${criteria.map(value => `- ${value.trim()}`).join("\n")}`);
    return requirements.length > 0 ? `${task}\n\n${requirements.join("\n\n")}` : task;
}


module.exports = { childTask, validate };
