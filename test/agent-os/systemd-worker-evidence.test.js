"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { renderUnit } = require("../../ci/agent-os-systemd-worker-evidence");
const shipped = fs.readFileSync(path.join(__dirname, "../../deploy/agent-os-validation-worker.service"), "utf8");
const cwd = "/opt/agent-os-test";
const store = "/srv/agent-os-fixture/store";
const input = { uid: 1010, gid: 1010, cwd, store, args: ["/usr/bin/node", cwd + "/bin/agent-os-catalog.js", store, "worker"] };

test("the guest unit uses only its test account and store while retaining the shipped restrictions", () => {
    const rendered = renderUnit(shipped, input);
    for (const line of ["User=1010", "Group=1010", `WorkingDirectory=${cwd}`, `ExecStart=${input.args.join(" ")}`, `ReadWritePaths=${store}`,
        "PrivateNetwork=true", "NoNewPrivileges=true", "RestrictAddressFamilies=AF_UNIX", "UMask=0077", "Environment=AGENT_ENV_FILE=none AGENT_OS_VALIDATOR_MAX_PARALLEL=1"]) {
        assert.ok(rendered.split("\n").includes(line), `Missing ${line}`);
    }
    assert.doesNotMatch(rendered, /^EnvironmentFile=/m);
});

test("guest preparation rejects privilege, ambiguous paths, inconsistent scope and weakened templates", () => {
    for (const invalid of [{ ...input, uid: 0 }, { ...input, gid: 0 }, { ...input, cwd: "/opt/unsafe path" }, { ...input, cwd: "/opt/%i" },
        { ...input, store: "/srv/an-unrelated-store" }, { ...input, args: [...input.args.slice(0, -1), "doctor"] }]) {
        assert.throws(() => renderUnit(shipped, invalid));
    }
    for (const invalid of [shipped.replace("PrivateNetwork=true", "PrivateNetwork=false"), shipped + "\nEnvironmentFile=/synthetic/example\n",
        shipped + "\nExecStart=/usr/bin/some-other-tool\n"]) assert.throws(() => renderUnit(invalid, input));
});
