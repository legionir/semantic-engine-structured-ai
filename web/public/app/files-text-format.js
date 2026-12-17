/* The browser normalizes textarea line endings. Keep the original disk
   format separate so an ordinary edit does not convert the whole file. */
export function textFormat(raw) {
    if (typeof raw !== "string") return { content: null };
    const bom = raw.startsWith("\uFEFF");
    const text = bom ? raw.slice(1) : raw;
    let lineEnding = null;
    let mixedLineEndings = false;
    for (const [ending] of text.matchAll(/\r\n|\r|\n/g)) {
        if (lineEnding && lineEnding !== ending) { mixedLineEndings = true; break; }
        lineEnding = ending;
    }
    return { content: text.replace(/\r\n?/g, "\n"), bom, lineEnding: lineEnding || "\n", mixedLineEndings };
}

export function diskText(file, draft) {
    const text = file.lineEnding && file.lineEnding !== "\n" ? draft.replace(/\n/g, file.lineEnding) : draft;
    return file.bom ? `\uFEFF${text}` : text;
}
