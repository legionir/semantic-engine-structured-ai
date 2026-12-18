const MAX_REPORT_BYTES = 256 * 1024;
const MAX_SUITES = 128;
const MAX_CASES = 2500;
const MAX_DETAILS = 20;
const MAX_DEPTH = 12;
const diagnostic = new Set(["system-out", "system-err", "properties"]);
const outcomes = new Map([["failure", "failed"], ["error", "errors"], ["skipped", "skipped"]]);
const blank = () => ({ passed: 0, failed: 0, errors: 0, skipped: 0 });
const keys = Object.keys(blank());
const invalid = () => Object.assign(new Error("Invalid or inconsistent JUnit report"), { code: "JUNIT_INVALID" });
const nameOf = node => node.namespaceURI ? "" : node.localName;
const total = row => keys.reduce((sum, key) => sum + row[key], 0);
const sample = (label, fallback) => Array.from(String(label || "").replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, " ").trim())
    .slice(0, 120).join("") || fallback;

function consistent(node, counts) {
    for (const [attr, value] of [["tests", total(counts)], ["failures", counts.failed], ["errors", counts.errors], ["skipped", counts.skipped]]) {
        if (!node.hasAttribute(attr)) continue;
        const reported = node.getAttribute(attr);
        if (!/^\d{1,6}$/.test(reported) || Number(reported) !== value) throw invalid();
    }
}

// Accept the built-in runner's JUnit XML and bounded conventional suite trees.
// Never expose log bodies, times, properties, document markup or links.
export function summarizeJUnit(bytes, parser = new DOMParser()) {
    if (!ArrayBuffer.isView(bytes) || bytes.byteLength > MAX_REPORT_BYTES) throw invalid();
    let xml;
    try { xml = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
    catch { throw invalid(); }
    if (/<!\s*(?:DOCTYPE|ENTITY)\b|<\?(?!xml[\t\r\n ])/i.test(xml)) throw invalid();
    const report = parser.parseFromString(xml, "application/xml");
    const root = report.documentElement;
    if (!root || report.doctype || report.getElementsByTagNameNS("*", "parsererror").length) throw invalid();
    let suites = 0, cases = 0;
    const details = [], suiteRows = [];
    function inspectCase(node, suite) {
        if (++cases > MAX_CASES) throw invalid();
        const marks = new Set();
        for (const child of node.children) {
            const key = nameOf(child);
            if (outcomes.has(key)) marks.add(outcomes.get(key));
            else if (!diagnostic.has(key)) throw invalid();
        }
        if (marks.size > 1) throw invalid();
        const [result = "passed"] = marks;
        if ((result === "failed" || result === "errors") && details.length < MAX_DETAILS) details.push({ result, suite,
            name: sample(node.getAttribute("name"), "Unnamed test case") });
        return result;
    }
    function inspectSuite(node, depth, ancestors = []) {
        if (++suites > MAX_SUITES || depth > MAX_DEPTH) throw invalid();
        const type = nameOf(node);
        if (type !== "testsuite" && type !== "testsuites") throw invalid();
        const counts = blank();
        const label = sample(node.getAttribute("name"), "");
        const trail = label ? [...ancestors, label] : ancestors;
        const own = blank(), name = label || "Unnamed suite";
        if (type === "testsuite") suiteRows.push({ name, parents: ancestors, own });
        for (const child of node.children) {
            const name = nameOf(child);
            if (name === "testsuite" || name === "testsuites") {
                const branch = inspectSuite(child, depth + 1, trail);
                for (const key of keys) counts[key] += branch[key];
            } else if (type === "testsuite" && name === "testcase") {
                const result = inspectCase(child, label || "Unnamed suite");
                counts[result]++;
                own[result]++;
            } else if (!diagnostic.has(name)) throw invalid();
        }
        consistent(node, counts);
        return counts;
    }
    const counts = inspectSuite(root, 1);
    return { ...counts, cases: total(counts), details, limited: counts.failed + counts.errors > details.length,
        suiteSummaries: suiteRows.filter(row => total(row.own)).map(({ name, parents, own }) => ({ name, parents, ...own, cases: total(own) })) };
}
