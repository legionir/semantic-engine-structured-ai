"use strict";

/*
|--------------------------------------------------------------------------
| Skill index (the prompt's available_skills list)
|--------------------------------------------------------------------------
|
| Only the skills sent to the AI (SkillSelection), each description cut to
| SKILL_INDEX_DESCRIPTION_CHARS. Once the entries reach SKILL_INDEX_MAX_CHARS
| the rest are listed by name only: every enabled skill stays choosable,
| and enabling many of them cannot make every request pay for all of
| their descriptions.
|
| Plan P7: the list is rebuilt only when its inputs change — the skills (a
| registry entry by identity, a SKILL.md skill by content), the operator's
| selection and the two size settings. The selection file is read once per
| build, not once per skill. The result is frozen and shared.
|--------------------------------------------------------------------------
*/

const settings = require("../../config");
const { isPromptEnabled, readOverrides } = require("./SkillSelection");


/*
| What the prompt carries: enough to choose, never enough to work from.
*/

function shorten(text, limit) {

    const value = String(text || "").replace(/\s+/g, " ").trim();

    if (value.length <= limit) return value;

    /* "Audit of X: a, b, c. Use when …" — the opening clause says what it is */
    const clause = /^(.{20,}?)(?::\s|\.\s)/.exec(value);
    if (clause && clause[1].length <= limit) return clause[1];

    const cut = value.slice(0, Math.max(1, limit - 1));
    const space = cut.lastIndexOf(" ");

    return `${(space > limit * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;:.-]+$/, "")}…`;
}


const CACHE = {
    signatures: null,
    overrides: null,
    perSkill: null,
    budget: null,
    value: null,
    registry: null,
    generation: 0,
    ids: new WeakMap()
};


/* a registry entry is immutable until the registry reloads; a SKILL.md
   skill is re-read from disk, so it is compared by what the index shows */
function signature(skill, registry) {

    if (CACHE.registry !== registry) {
        CACHE.registry = registry;
        CACHE.generation += 1;
        CACHE.ids = new WeakMap();
        (registry || []).forEach((entry, index) => CACHE.ids.set(entry, `#${CACHE.generation}.${index}`));
    }

    return CACHE.ids.get(skill) ||
        `${skill.name}\u0000${skill.description || ""}\u0000${(skill.triggers || []).join(",")}`;
}


function sameSignatures(previous, skills, registry) {

    if (!previous || previous.length !== skills.length) return null;

    const next = new Array(skills.length);

    for (let index = 0; index < skills.length; index++) {
        next[index] = signature(skills[index], registry);
        if (next[index] !== previous[index]) return null;
    }

    return next;
}


function build(skills, overrides, perSkill, budget) {

    let used = 0;

    return skills.filter(skill => isPromptEnabled(skill, overrides)).map(skill => {

        const full = {
            name: skill.name,
            description: shorten(skill.description, perSkill),
            ...(Array.isArray(skill.triggers) && skill.triggers.length > 0
                ? { triggers: skill.triggers }
                : {})
        };

        const size = JSON.stringify(full).length + 1;

        if (used + size <= budget) {
            used += size;
            return Object.freeze(full);
        }

        return Object.freeze({ name: skill.name });
    });
}


function skillIndex(skills, registry) {

    const perSkill = settings.get("SKILL_INDEX_DESCRIPTION_CHARS");
    const budget = settings.get("SKILL_INDEX_MAX_CHARS");
    const overrides = readOverrides();

    const unchanged =
        CACHE.value !== null &&
        CACHE.overrides === overrides &&
        CACHE.perSkill === perSkill &&
        CACHE.budget === budget &&
        sameSignatures(CACHE.signatures, skills, registry) !== null;

    if (!unchanged) {
        CACHE.signatures = skills.map(skill => signature(skill, registry));
        CACHE.overrides = overrides;
        CACHE.perSkill = perSkill;
        CACHE.budget = budget;
        CACHE.value = Object.freeze(build(skills, overrides, perSkill, budget));
    }

    return CACHE.value;
}


module.exports = { skillIndex, shorten };
