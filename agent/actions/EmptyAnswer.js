"use strict";

/*
|--------------------------------------------------------------------------
| Empty answer (RT-7, R43)
|--------------------------------------------------------------------------
|
| An empty answer is not an unexplained parser failure. The reason (stream
| cut before any output, reasoning without an answer, or the length cap)
| goes on the error so the log says why and the retry can react instead of
| blindly sending the request again.
|--------------------------------------------------------------------------
*/

const ctx = require("./context");

const { modelResponseError } = require("./ActionErrors");


function emptyAnswerError(data) {

    const message = data?.choices?.[0]?.message || {};
    const finishReason = data?.choices?.[0]?.finish_reason || null;

    const reasoningChars =
        String(message.reasoning_content || message.reasoning || "").length;

    const content =
        typeof message.content === "string" ? message.content : "";

    const contentChars = content.trim().length;

    /* Text the parser could not read is not an empty answer: the loud
       unreadable-response error keeps the correction path working. */
    if (contentChars > 0) {

        return modelResponseError(
            `AI returned neither structured JSON nor a native tool call. Content: ${
                content.slice(0, 200)
            }`,
            "UNREADABLE_RESPONSE",
            {
                rejected_response: content.slice(0, 400)
            }
        );
    }

    let reason;

    if (finishReason === "length") {
        reason = "the answer hit its token limit before any content arrived";
    } else if (reasoningChars > 0) {
        reason = `the answer carried only reasoning (${reasoningChars} chars) and no content`;
    } else {
        reason = "the stream ended before any output arrived";
    }

    ctx.events.emit("response:empty", {
        reason,
        finish_reason: finishReason,
        reasoning_chars: reasoningChars,
        content_chars: contentChars
    });

    return modelResponseError(
        `AI returned an empty answer: ${reason}.`,
        "EMPTY_ANSWER",
        {
            empty_reason: reason,
            finish_reason: finishReason,
            reasoning_chars: reasoningChars
        }
    );
}


module.exports = { emptyAnswerError };
