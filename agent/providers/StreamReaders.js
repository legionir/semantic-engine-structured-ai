"use strict";

/*
|--------------------------------------------------------------------------
| Stream readers (roadmap P1-1)
|--------------------------------------------------------------------------
|
| Server-sent events (OpenAI, Azure, OpenRouter, Anthropic, Gemini) and
| newline-delimited JSON (Ollama). Chunks may split a line, an event or
| a multi-byte character anywhere; both readers buffer across chunks.
|--------------------------------------------------------------------------
*/

const MAX_STREAM_BYTES = 32 * 1024 * 1024;
const MAX_LINE_CHARS = 2 * 1024 * 1024;

async function* readLines(chunks) {

    const decoder = new TextDecoder("utf-8");

    let buffer = "";
    let bytes = 0;

    for await (const chunk of chunks) {

        bytes += typeof chunk === "string" ? Buffer.byteLength(chunk) : chunk.byteLength;
        if (bytes > MAX_STREAM_BYTES) throw new Error("provider stream exceeded the byte limit");

        buffer +=
            typeof chunk === "string"
                ? chunk
                : decoder.decode(chunk, { stream: true });

        let index;

        while ((index = buffer.indexOf("\n")) !== -1) {

            if (index > MAX_LINE_CHARS) throw new Error("provider stream line exceeded the limit");
            let line = buffer.slice(0, index);

            buffer = buffer.slice(index + 1);

            if (line.endsWith("\r")) {
                line = line.slice(0, -1);
            }

            yield line;
        }
        if (buffer.length > MAX_LINE_CHARS) throw new Error("provider stream line exceeded the limit");
    }

    buffer += decoder.decode();

    if (buffer !== "") {
        yield buffer.endsWith("\r") ? buffer.slice(0, -1) : buffer;
    }
}


async function* readSse(chunks) {

    let event = "";
    let data = [];
    let dataLength = 0;

    for await (const line of readLines(chunks)) {

        if (line === "") {

            if (data.length > 0) {
                yield { event: event || "message", data: data.join("\n") };
            }

            event = "";
            data = [];
            dataLength = 0;

            continue;
        }

        if (line.startsWith(":")) {
            continue;
        }

        const colon = line.indexOf(":");

        const field = colon === -1 ? line : line.slice(0, colon);

        let value = colon === -1 ? "" : line.slice(colon + 1);

        if (value.startsWith(" ")) {
            value = value.slice(1);
        }

        if (field === "event") {
            event = value;
        } else if (field === "data") {
            dataLength += value.length + 1;
            if (dataLength > MAX_LINE_CHARS) throw new Error("provider stream event exceeded the limit");
            data.push(value);
        }
    }

    if (data.length > 0) {
        yield { event: event || "message", data: data.join("\n") };
    }
}


async function* readNdjson(chunks) {

    for await (const line of readLines(chunks)) {

        const text = line.trim();

        if (text !== "") {
            yield JSON.parse(text);
        }
    }
}


/* SSE data as JSON; keep-alive pings and non-JSON lines are skipped. */
function parseEventData(event) {

    const text = String(event.data || "").trim();

    if (text === "" || text === "[DONE]") {
        return null;
    }

    try {
        return JSON.parse(text);
    } catch {
        return null;
    }
}


module.exports = {
    readLines,
    readSse,
    readNdjson,
    parseEventData
};
