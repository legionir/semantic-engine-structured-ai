import { element, projectFilePanel } from "./project-file-panel.js";
import { summarizeJUnit } from "./junit-summary.mjs";

const paths = Object.freeze(["junit.xml", "reports/junit.xml"]);

export function projectTests(parent, projectId) {
    return projectFilePanel(parent, projectId, {
        paths, className: "os-project-tests", title: "Test results", noun: "The test report", limitKiB: 256,
        instructions: "Read a saved JUnit report from this project. This does not run tests or check the current CI state.",
        label: "Report", button: "Show results", empty: "No report opened.", invalid: { JUNIT_INVALID: "is not a supported, consistent JUnit report." },
        render(content, selected, bytes) {
            const report = summarizeJUnit(bytes);
            if (!report.cases) return `${selected} is a saved report with no test case records.`;
            const row = element(content, "ul");
            row.className = "os-project-test-counts";
            row.setAttribute("aria-label", "Reported test case counts");
            for (const [label, count] of [["Passed", report.passed], ["Failed", report.failed], ["Errors", report.errors], ["Skipped", report.skipped]]) {
                const item = element(row, "li");
                element(item, "strong", `${count}`);
                element(item, "span", label);
            }
            if (report.details.length) {
                element(content, "h4", "Reported failures and errors");
                const issues = element(content, "ul");
                issues.className = "os-project-test-issues";
                for (const { result, name, suite } of report.details) {
                    element(issues, "li", `${result === "failed" ? "Failed" : "Error"}: ${name} · ${suite}`);
                }
                if (report.limited) element(content, "p", "Showing the first 20 failures or errors. Counts include all reported cases.");
            }
            return `${selected} · Saved report · ${report.cases} test ${report.cases === 1 ? "case" : "cases"}`;
        }
    });
}
