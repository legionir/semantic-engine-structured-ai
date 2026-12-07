"use strict";

/*
| Model output for plan ownership is normalised before it is judged, so a
| recoverable omission (one obvious step, criteria as a string, criteria the
| plan step already states) never costs an INVALID_DELEGATION retry. The
| delegation object is mutated so DelegationRunner and PlanProgressSync see
| the repaired fields.
*/

function cleanCriteria(value) {

    if (typeof value === "string") {
        return value.trim() === "" ? null : [value.trim()];
    }
    if (!Array.isArray(value)) return null;

    const items = value
        .filter(item => typeof item === "string" && item.trim() !== "")
        .map(item => item.trim());
    return items.length > 0 ? items : null;
}

function criteriaFromStep(step) {

    for (const field of ["acceptance_criteria", "acceptance", "done_when"]) {
        const items = cleanCriteria(step?.[field]);
        if (items) return items;
    }

    const parts = [step?.title, step?.description]
        .filter(value => typeof value === "string" && value.trim() !== "")
        .map(value => value.trim());
    return parts.length > 0 ? [`Plan step "${step.id}" is complete: ${parts.join(" - ")}`] : null;
}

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
        if (!delegation || typeof delegation !== "object") continue;
        if (typeof delegation.plan_step_id === "string") {
            delegation.plan_step_id = delegation.plan_step_id.trim();
        }
        if (delegation.plan_step_id === "") delegation.plan_step_id = null;
        if (delegation.plan_step_id !== undefined && delegation.plan_step_id !== null &&
            typeof delegation.plan_step_id !== "string") {
            fail("delegation.plan_step_id must be a non-empty string when provided.");
        }
        if (delegation.acceptance_criteria !== undefined && delegation.acceptance_criteria !== null) {
            delegation.acceptance_criteria = cleanCriteria(delegation.acceptance_criteria);
        }
    }

    if (!planSummary?.exists || assigned.length === 0) {
        return true;
    }

    for (const delegation of items) {

        if (!delegation || typeof delegation !== "object") continue;
        const owner = delegation.agent || delegation.persona;
        const assignedToOwner = assigned.filter(step => step.agent === owner);

        if (assignedToOwner.length === 0) {
            continue;
        }

        const openIds = assignedToOwner.map(step => `"${step.id}"`).join(", ");

        if (typeof delegation.plan_step_id !== "string") {
            if (assignedToOwner.length !== 1) {
                fail(`Delegation "${delegation.id}" to "${owner}" must include plan_step_id for an assigned open plan step. Open steps for "${owner}": ${openIds}.`);
            }
            delegation.plan_step_id = assignedToOwner[0].id;
        }

        const step = assignedToOwner.find(item => item.id === delegation.plan_step_id);

        if (!step) {
            fail(`Plan step "${delegation.plan_step_id}" is not an open step assigned to "${owner}". Open steps for "${owner}": ${openIds}.`);
        }

        if (!delegation.acceptance_criteria) {
            const derived = criteriaFromStep(step);
            if (!derived) {
                fail(`Delegation "${delegation.id}" must include acceptance_criteria for plan step "${step.id}". Open steps for "${owner}": ${openIds}.`);
            }
            delegation.acceptance_criteria = derived;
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
