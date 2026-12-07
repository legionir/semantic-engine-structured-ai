"use strict";

/*
|--------------------------------------------------------------------------
| Plan-only intent (R34)
|--------------------------------------------------------------------------
|
| A run that only asked for a plan must never be pushed back into coding
| by the open-steps continuation gate. The composer's Plan toggle sets
| plan_mode explicitly, but a plain-language request ("only write the
| plan, do not write any code yet") used to slip past the gate. This
| module recognises that request from the task text so the run starts in
| plan mode and its final answer waits for approval like any other plan.
|--------------------------------------------------------------------------
*/

/*
| Markers that name the plan themselves: one is enough. A bare restriction
| ("do not touch the config files", "wait for my review before pushing")
| is an ordinary constraint on a coding task, not a plan-only request, so
| those live in PLAN_SENTENCE_MARKERS below and only count when "plan"
| appears in the same sentence.
*/
const PLAN_ONLY_MARKERS = [
    /* English */
    /\bonly\s+(write|create|produce|draft|prepare)\b[^.!?\n]*\bplan\b/i,
    /\bplan\s+only\b/i,
    /\bplan[- ]only\s+mode\b/i,
    /\bno\s+code\s+yet\b/i,
    /\b(don'?t|do\s+not)\s+(write|start)\b[^.!?\n]*\bcode\s+yet\b/i,
    /\bjust\s+the\s+plan\b/i,
    /\bplan\s+first\b[^.!?\n]*\b(approv|confirm|review)/i,
    /* Persian */
    /\u0641\u0642\u0637\s*\u067e\u0644\u0646/,
    /\u0641\u0642\u0637\s*\u0645\u0631\u062d\u0644\u0647\u200c\u0628\u0646\u062f\u06cc/,
    /\u0628\u062f\u0648\u0646\s*\u06a9\u062f/,
    /\u06a9\u062f\s*\u0646\u0646\u0648\u06cc\u0633/,
    /\u0641\u0642\u0637\s*\u0641\u0647\u0645/,
    /\u062a\u0627\s*\u062a\u0623\u06cc\u06cc\u062f\s*\u0645\u0646\s*\u0686\u06cc\u0632\u06cc\s*\u0646\u0646\u0648\u06cc\u0633/,
    /\u0646\u0648\u0634\u062a\u0646\u0650\s*\u06a9\u062f\s*\u0634\u0631\u0648\u0639\s*\u0646\u06a9\u0646/
];

/* restrictions that mean "plan only" only in a sentence that says "plan" */
const PLAN_SENTENCE_MARKERS = [
    /\b(don'?t|do\s+not)\s+(write|start|touch)\b[^.!?\n]*\bcode\b/i,
    /\bwithout\s+writing\s+(any\s+)?code\b/i,
    /\bwait\s+for\s+(my\s+)?(approval|confirmation|review)\b/i
];

const PLAN_WORD = /\bplan\b/i;

/* sentence boundaries, Persian question mark included */
const SENTENCE_SPLIT = /[.!?\u061f\n]+/;

const NEGATION_MARKERS = [
    /\bdon'?t\s+(just\s+)?plan\b/i,
    /\bnot\s+just\s+the\s+plan\b/i,
    /\bno\s+plan\b/i,
    /\bexecute\s+the\s+plan\b/i,
    /\bimplement\s+the\s+plan\b/i,
    /\u067e\u0644\u0646\s*\u0631\u0648\s*\u0627\u062c\u0631\u0627\s*\u06a9\u0646/,
    /\u0641\u0642\u0637\s*\u067e\u0644\u0646\s*\u0646\u0647/,
    /\u0628\u062f\u0648\u0646\s*\u067e\u0644\u0646/
];

function detectPlanOnly(text) {

    if (typeof text !== "string" || text.trim() === "") {
        return { detected: false, marker: null };
    }

    for (const marker of NEGATION_MARKERS) {
        if (marker.test(text)) {
            return { detected: false, marker: null };
        }
    }

    for (const marker of PLAN_ONLY_MARKERS) {
        if (marker.test(text)) {
            return { detected: true, marker: marker.source };
        }
    }

    for (const sentence of text.split(SENTENCE_SPLIT)) {

        if (!PLAN_WORD.test(sentence)) continue;

        for (const marker of PLAN_SENTENCE_MARKERS) {
            if (marker.test(sentence)) {
                return { detected: true, marker: marker.source };
            }
        }
    }

    return { detected: false, marker: null };
}


module.exports = {
    detectPlanOnly
};
