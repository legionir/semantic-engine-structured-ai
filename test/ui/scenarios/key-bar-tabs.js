"use strict";

/*
| Console behaviour — the provider key bar and the MCP tabs (G6-3 / B8, UI-4.1)
|
| Runs inside ui.test.js after providers-layers. A provider whose secret has
| a very long name: the bar truncates it in CSS (never in the text), the
| 44px Copy button copies the whole name and never the key, and picking an
| MCP tab scrolls that tab into view.
*/

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { waitFor } = require("../../helpers/wait-for");

const STYLES = path.join(__dirname, "..", "..", "..", "web", "public", "styles");


function rule(file, selector) {

    const css = fs.readFileSync(path.join(STYLES, file), "utf8");
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const match = css.match(new RegExp(`(^|\\n)${escaped}\\s*\\{([^}]*)\\}`));
    assert.ok(match, `${file} has a ${selector} rule`);
    return match[2];
}


module.exports = async function KeyBarTabs({ test, backdrops, console_ }) {

    const longName = `PROVIDER_${"very_long_secret_name_".repeat(6)}end`;
    const providers = [{ id: "longkey", type: "openai", baseUrl: "https://api.long.example/v1", apiKey: `\${secret:${longName}}` }];
    const original = (await (await fetch("/api/settings")).json()).settings;
    const closeAll = async () => {
        for (let i = 0; i < 8 && backdrops().length; i++) {
            Modal.closeTop("test");
            await new Promise(resolve => setTimeout(resolve, 0));
        }
    };

    await test("key bar: a long secret name is truncated by CSS, kept whole in the text, and Copy copies it whole", async () => {

        console_.reply("GET /api/settings", {
            settings: [
                ...original.filter(item => item.key !== "PROVIDERS"),
                { key: "PROVIDERS", group: "endpoint", type: "string", value: JSON.stringify(providers), source: "default", description: "" }
            ]
        });

        let copied = null;
        const realClipboard = Object.getOwnPropertyDescriptor(window.navigator, "clipboard");
        Object.defineProperty(window.navigator, "clipboard", { value: { writeText: async text => { copied = text; } }, configurable: true });

        try {
            document.getElementById("llmSettingsButton").dispatch("click");
            await waitFor(() => document.querySelector('.provider-entry[data-provider="longkey"] .provider-key-bar'), { label: "the provider key bar" });

            const bar = document.querySelector('.provider-entry[data-provider="longkey"] .provider-key-bar');
            const value = bar.querySelector(".provider-key-value");
            assert.equal(value.textContent, `key: set (${longName})`, "the text keeps the whole name; truncation is visual only");
            assert.doesNotMatch(bar.textContent, /…/, "no ellipsis is written into the text");

            const valueCss = rule("controls.css", ".provider-key-value");
            assert.match(valueCss, /text-overflow:\s*ellipsis/);
            assert.match(valueCss, /white-space:\s*nowrap/);
            assert.match(valueCss, /overflow:\s*hidden/);
            assert.match(valueCss, /min-width:\s*0/, "the value may shrink inside the flex bar");
            assert.match(rule("controls.css", ".provider-key-bar"), /min-width:\s*0/);

            const copy = bar.querySelector(".provider-key-copy");
            assert.ok(copy, "a set key offers Copy");
            assert.match(rule("controls.css", ".provider-key-copy"), /min-height:\s*var\(--tap-min\)/, "Copy is a 44px target");
            assert.match(rule("controls.css", ".provider-key-copy"), /flex:\s*none/, "Copy never shrinks under a long name");

            copy.dispatch("click");
            await waitFor(() => copied !== null, { label: "the clipboard write" });
            assert.equal(copied, longName, "the whole secret name, never the reference or the key");
            await waitFor(() => /Secret name copied/.test(document.body.textContent), { label: "the copied toast" });
        } finally {
            if (realClipboard) Object.defineProperty(window.navigator, "clipboard", realClipboard);
            else delete window.navigator.clipboard;
            console_.reply("GET /api/settings", { settings: original });
            await closeAll();
        }
    });

    await test("MCP tabs: picking a tab makes it active and scrolls it into view", async () => {

        await closeAll();
        assert.equal(backdrops().length, 0, "starts with the MCP dialog closed");
        console_.reply("/api/mcp", { enabled: true, servers: [], tools: [], problems: [], tool_count: 0 });
        console_.reply("/api/mcp/config", { text: "{\n  \"mcpServers\": {}\n}\n", path: "/workspace/.agent/mcp.json" });

        /* the prototype that really owns scrollIntoView for a button */
        let owner = Object.getPrototypeOf(document.createElement("button"));
        while (owner && !Object.prototype.hasOwnProperty.call(owner, "scrollIntoView")) owner = Object.getPrototypeOf(owner);
        owner = owner || window.Element.prototype;
        const real = Object.getOwnPropertyDescriptor(owner, "scrollIntoView");
        const scrolled = [];
        Object.defineProperty(owner, "scrollIntoView", {
            configurable: true, writable: true,
            value: function scrollIntoView(options) { scrolled.push({ node: this, options }); }
        });

        try {
            document.getElementById("mcpButton").dispatch("click");
            await waitFor(() => document.querySelectorAll(".mcp-tab").length === 7, { label: "the MCP tabs" });
            const tab = label => [...document.querySelectorAll(".mcp-tab")].find(item => item.textContent.trim() === label);

            tab("Connect").dispatch("click");
            await waitFor(() => tab("Connect").classList.contains("active"), { label: "Connect active" });
            const last = scrolled.at(-1);
            assert.ok(last, "the picked tab is scrolled into view");
            assert.equal(last.node.textContent.trim(), "Connect");
            assert.deepEqual(last.options, { inline: "center", block: "nearest" }, "centred in the strip, the page does not jump");

            tab("Servers").dispatch("click");
            await waitFor(() => tab("Servers").classList.contains("active"), { label: "Servers active" });
            assert.equal(scrolled.at(-1).node.textContent.trim(), "Servers");
            assert.equal(document.querySelectorAll(".mcp-tab.active").length, 1, "one active tab");

            assert.match(rule("dialogs.css", ".mcp-tabs"), /overflow-x:\s*auto/, "the strip scrolls instead of wrapping");
            assert.match(rule("dialogs.css", ".mcp-tabs"), /flex-wrap:\s*nowrap/);

        } finally {
            if (real) Object.defineProperty(owner, "scrollIntoView", real);
            else delete owner.scrollIntoView;
            await closeAll();
        }
    });

    await test("MCP tabs: the overflow menu lists every tab and jumps to a hidden one", async () => {

        await closeAll();
        assert.equal(backdrops().length, 0, "starts with the MCP dialog closed");
        console_.reply("/api/mcp", { enabled: true, servers: [], tools: [], problems: [], tool_count: 0 });
        console_.reply("/api/mcp/config", { text: "{\n  mcpServers: {}\n}\n", path: "/workspace/.agent/mcp.json" });

        let owner = Object.getPrototypeOf(document.createElement("button"));
        while (owner && !Object.prototype.hasOwnProperty.call(owner, "scrollIntoView")) owner = Object.getPrototypeOf(owner);
        owner = owner || window.Element.prototype;
        const real = Object.getOwnPropertyDescriptor(owner, "scrollIntoView");
        const scrolled = [];
        Object.defineProperty(owner, "scrollIntoView", {
            configurable: true, writable: true,
            value: function scrollIntoView(options) { scrolled.push({ node: this, options }); }
        });

        try {
            document.getElementById("mcpButton").dispatch("click");
            await waitFor(() => document.querySelectorAll(".mcp-tab").length === 7, { label: "the MCP tabs" });

            const menu = document.querySelector(".mcp-tab-menu");
            assert.ok(menu, "the strip has an overflow menu for hidden tabs");
            const labels = [...menu.querySelectorAll(".mcp-tab-menu-item")].map(item => item.textContent.trim());
            assert.deepEqual(labels, ["Servers", "Catalogue", "Registry", "Import", "Secrets", "Raw JSON", "Connect"]);

            menu.open = true;
            const pick = label => [...menu.querySelectorAll(".mcp-tab-menu-item")].find(item => item.textContent.trim() === label);
            pick("Secrets").dispatch("click");
            await waitFor(() => {
                const active = document.querySelector(".mcp-tab.active");
                return active && active.textContent.trim() === "Secrets";
            }, { label: "Secrets active after the menu jump" });
            assert.equal(menu.open, false, "the menu closes after the jump");
            assert.equal(scrolled.at(-1).node.textContent.trim(), "Secrets");
            assert.equal(pick("Secrets").getAttribute("aria-checked"), "true");
            assert.equal(document.querySelectorAll(".mcp-tab.active").length, 1, "one active tab");
        } finally {
            if (real) Object.defineProperty(owner, "scrollIntoView", real);
            else delete owner.scrollIntoView;
            await closeAll();
        }
    });
};
