"use strict";

/*--------------------------------------------------------------------------|
| Delegation contract message (RT-16 / R13)                                  |
|--------------------------------------------------------------------------|
| A delegation to a registered agent must carry only agent + task: persona, |
| skills and tools ride along in the registry, not in the call. The runtime |
| self-heals (RegisteredAgentDelegationRepair drops the extra fields and     |
| emits response:repaired); when the agent is unknown the validator still    |
| rejects with a message that shows the exact minimal shape to resend.      |
| Estimated usage with reasoning_content is covered by                       |
| test/runtime/request-usage.test.js ("estimated usage counts               |
| reasoning_content into the output tokens").                                |
|--------------------------------------------------------------------------*/

const assert = require("assert");
const path = require("path");

process.env.WORKSPACE_ROOT = process.env.WORKSPACE_ROOT || require("os").tmpdir();

const REPO = path.resolve(__dirname, "..", "..");

const context = require(path.join(REPO, "agent", "actions", "context"));
const { validateAction } = require(path.join(REPO, "agent", "actions", "ActionValidator"));
const Repair = require(path.join(REPO, "agent", "actions", "RegisteredAgentDelegationRepair"));

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

function delegateAction(delegation) {
    return {
        version: "1.0",
        action: "delegate",
        tool_calls: null,
        delegations: [{
            id: "d1",
            agent: "some-agent",
            persona: null,
            skills: null,
            tools: null,
            task: "Do the thing.",
            depends_on: [],
            ...delegation
        }],
        response: null,
        data: null,
        error: null
    };
}

test("unknown agent with skills set: the error names the rule and shows the minimal shape", () => {
    assert.throws(
        () => validateAction(delegateAction({ skills: ["search"] })),
        (error) => {
            assert.match(error.message, /must set persona, skills and tools to null/);
            assert.ok(
                error.message.includes('{"agent": "<name>", "task": "..."}'),
                "the message must carry the exact resend example, got: " + error.message
            );
            return true;
        }
    );
});

test("unknown agent with tools set: same contract message", () => {
    assert.throws(
        () => validateAction(delegateAction({ agent: "ghost", tools: ["fs_read"] })),
        /must set persona, skills and tools to null.*\{"agent": "<name>", "task": "\.\.\."\}/
    );
});

test("registered agent: repair drops the extra fields and announces it", () => {
    const emitted = [];
    context.bind({
        isRegisteredAgent: (name) => name === "implementation",
        events: { emit: (type, payload) => emitted.push({ type, payload }) },
        logLine: () => {}
    });
    try {
        const delegation = {
            id: "d1",
            agent: "implementation",
            persona: "should-go",
            skills: ["search"],
            tools: ["fs_read"],
            task: "Build it.",
            depends_on: []
        };
        const dropped = Repair.normalize(delegation);
        assert.deepEqual(dropped.sort(), ["persona", "skills", "tools"]);
        assert.equal(delegation.persona, null);
        assert.equal(delegation.skills, null);
        assert.equal(delegation.tools, null);
        const repair = emitted.find((item) => item.type === "response:repaired");
        assert.ok(repair, "expected a response:repaired event");
        assert.equal(repair.payload.repair, "registered_agent_delegation");
        assert.deepEqual(repair.payload.dropped_fields.sort(), ["persona", "skills", "tools"]);
        assert.doesNotThrow(() => validateAction(delegateAction({
            agent: "implementation",
            persona: null,
            skills: null,
            tools: null,
            task: "Build it."
        })));
    } finally {
        context.bind({ isRegisteredAgent: () => false, events: { emit() {} }, logLine: () => {} });
    }
});

test("minimal registered-agent delegation passes validation untouched", () => {
    assert.doesNotThrow(() => validateAction(delegateAction({
        agent: "ghost-who-walks",
        persona: null,
        skills: null,
        tools: null
    })));
});

(async () => {
    let failed = 0;
    for (const { name, fn } of tests) {
        try {
            await fn();
            console.log("  ok   " + name);
        } catch (error) {
            failed++;
            console.log("  FAIL " + name + "\n       " + error.stack);
        }
    }
    console.log("\n" + (tests.length - failed) + "/" + tests.length + " passed");
    process.exit(failed ? 1 : 0);
})();
