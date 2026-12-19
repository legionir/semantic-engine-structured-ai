import { element, projectFilePanel, projectReportList } from "./project-file-panel.js";
import { summarizeJUnit } from "./junit-summary.mjs";

const paths = Object.freeze(["junit.xml", "reports/junit.xml"]);

function showSuites(content, suites) {
    const panel = element(content, "details");
    panel.className = "os-project-test-suites";
    element(panel, "summary", "Suites in this report");
    element(panel, "p", "Each row counts the test cases recorded directly in that suite. Nested suite cases are listed separately.");
    projectReportList(panel, suites, {
        label: "Filter suites by name", placeholder: "Example: smoke tests", noun: "suites", countLabel: "suites", countLabelSingular: "suite",
        ariaLabel: "Saved test suites", empty: "No suites match this filter.", match: row => [...row.parents, row.name].join(" "),
        render(li, row) {
            element(li, "strong", row.name);
            if (row.parents.length) element(li, "span", row.parents.join(" / "));
            element(li, "span", `${row.passed} passed · ${row.failed} failed · ${row.errors} ${row.errors === 1 ? "error" : "errors"} · ${row.skipped} skipped`);
        }
    });
}

export function projectTests(parent, projectId) {
    return projectFilePanel(parent, projectId, {
        paths, className: "os-project-tests", title: "Test results", noun: "The test report", limitKiB: 256,
        terminalWorkflow: "tests",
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
            if (report.suiteSummaries.length) showSuites(content, report.suiteSummaries);
            return `${selected} · Saved report · ${report.cases} test ${report.cases === 1 ? "case" : "cases"}`;
        }
    });
}
