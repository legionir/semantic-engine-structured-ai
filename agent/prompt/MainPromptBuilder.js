/*
|--------------------------------------------------------------------------
| Main Prompt Builder
|--------------------------------------------------------------------------
|
| The orchestrator's opening messages, moved out of agent.js
| (EXECUTION_PLAN Phase 5, گام ۲). Message order is contractual:
|
|   1. system prompt (text)
|   2. execution rules (text)
|   3. runtime_context (JSON)
|   3a. project_context (JSON — additive, only when a project is scoped)
|   3b. project_instructions (JSON — additive, only when the workspace has
|       AGENTS.md / CLAUDE.md files; see ProjectInstructionsBuilder)
|   4. available_skills (JSON — left out of a `/skill` turn)
|   5. available_personas (JSON, only when the agent may delegate)
|   6. available_agents (JSON)
|   7. task (user)
|
| Under AGENT_PROFILE=lite (plan P1, LiteProfile.js) only 1 (the lite
| prompt), 3, 3a, 3b and 7 are sent.
|
| Every section arrives as an injected closure so registry edits and
| text-file changes remain visible without a restart, exactly as
| before.
|--------------------------------------------------------------------------
*/

const { jsonSystem } = require("./PromptMessages");
const { matchTriggers } = require("../tools/skills/MarkdownSkills");


class MainPromptBuilder {

    constructor(deps) {

        this.deps = deps;

    }


    /*
    | The skills sent to the AI. Built on its own as well, because a
    | conversation refreshes it every turn (the operator may have changed
    | the selection) and leaves it out of a turn that attached a skill with
    | `/skill`, which carries its own complete skill instead.
    */
    skillIndexMessage(task) {

        /* lite: skills are found through skill_get, not listed */
        if (this.lite()) {
            return null;
        }

        const skills =
            this.deps.skillIndex();

        /* skills whose trigger words occur in the task (roadmap P3-02) */
        const suggested =
            matchTriggers(
                skills,
                task && task.trim() !== "" ? task : ""
            );

        return jsonSystem({
            type:
                "available_skills",

            note:
                "Names and descriptions only. Call skill_get before doing that kind of work to read its procedure and constraints.",

            /*
            | A skill is a plain file, so the ordinary file tools (and
            | their approvals) create one; no dedicated tool is needed.
            */
            adding_skills:
                "When the user asks you to save a procedure as a skill, or a procedure in this project will clearly recur, write .agent/skills/<name>/SKILL.md in the workspace: YAML front matter with name, description and optional triggers (a list of words), then the steps as Markdown. It is listed here from the next request; reuse or update an existing skill rather than duplicating it.",

            skills,

            ...(suggested.length > 0
                ? { suggested_for_this_task: suggested }
                : {})
        });
    }


    lite() {

        return typeof this.deps.isLite === "function" && this.deps.isLite();
    }


    build(task, { project, omitSkillIndex = false } = {}) {

        const deps = this.deps;
        const lite = this.lite();

        const projectMessage =
            deps.projectContextBuilder.build(project);

        const instructionsMessage =
            deps.projectInstructionsBuilder
                ? deps.projectInstructionsBuilder.build()
                : null;

        return [

            {
                role: "system",
                content:
                    deps.systemPrompt()
            },

            lite
                ? null
                : {
                    role: "system",
                    content:
                        deps.executionRules()
                },

            jsonSystem({
                type:
                    "runtime_context",

                context:
                    deps.runtimeContext()
            }),

            projectMessage,

            instructionsMessage,

            omitSkillIndex
                ? null
                : this.skillIndexMessage(task),

            /*
            | Personas exist so an ad-hoc agent can be composed. An
            | agent that may not delegate has no use for the catalogue,
            | so it is added below only when it can.
            |
            | Discussion personas are left out on purpose: they are not
            | delegation targets, they are run by the discussion engine
            | through discussion_start, and advertising all sixteen of
            | them would tax every request for a flow the orchestrator
            | reaches with a single tool call.
            */

            deps.mayDelegate()
                ? jsonSystem({
                      type:
                          "available_personas",

                      note:
                          "For composing an ad-hoc agent when no profile fits.",

                      personas:
                          deps.PERSONAS_OF()
                              .filter(
                                  persona =>
                                      !deps.discussionPersonaNames().has(
                                          persona.name
                                      )
                              )
                              .map(
                                  persona => ({
                                      name:
                                          persona.name,

                                      description:
                                          persona.description
                                  })
                              )
                  })
                : null,

            lite ? null : jsonSystem({
                type:
                    "available_agents",

                agents:
                    deps.AGENTS_OF()
                        .filter(
                            agent =>
                                agent.name !==
                                    "main_agent" &&
                                !agent.name.startsWith(
                                    "discussion_"
                                )
                        )
                        .map(
                        /*
                        | What choosing a specialist needs: what it
                        | is for and what it is allowed to do. Its
                        | output contract, its skills and its tool
                        | list are the sub-agent's own business, and
                        | were 3K characters of every request.
                        */

                        agent => ({
                            name:
                                agent.name,

                            description:
                                agent.description,

                            ...deps.describeCapability(agent),

                            can_delegate:
                                Boolean(agent.delegation?.enabled)
                        })
                    )
            }),

            {
                role: "user",
                content:
                    task && task.trim() !== ""
                        ? task
                        : deps.readTask()
            }
        ].filter(Boolean);
    }

}


module.exports = MainPromptBuilder;
