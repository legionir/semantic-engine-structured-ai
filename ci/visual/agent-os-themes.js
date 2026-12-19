"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const harness = require("./harness");
const { scaleText, layoutFindings } = require("./zoom-check");
const { packFile, previewFile } = require("../../agent/os/theme/Archive");
const { reviewFile } = require("../../agent/os/theme/ImportReview");
const catalog = require("../../agent/os/Catalog");
const example = require("../../docs/agent-os/example-card.json");
const { admitFile, disposition } = require("../../agent/os/theme/Store");
const { glass, neutral, fixture } = require("../../test/agent-os/fixtures/theme");
const token = "agent-os-theme-browser-fixture";
const password = "agent-os-theme-browser-password-fixture";
const prefix = "/theme-fixture";
const api = "/api/agent-os/v1/appearance";
const a = "project/theme-aurora";
const b = "project/theme-meridian";
const out = process.argv[2];
const viewport = { width: 1420, height: 900, deviceScaleFactor: 1 };
const capture = (page, name) => out ? page.screenshot({ path: path.join(out, `${name}.png`), captureBeyondViewport: false }) : null;

async function axe(page, label) {
    await page.evaluate(require("axe-core").source);
    const violations = await page.evaluate(async () => (await window.axe.run(document, { resultTypes: ["violations"] })).violations.map(row =>
        ({ id: row.id, impact: row.impact, targets: row.nodes.map(node => node.target.join(" ")) })));
    assert.deepEqual(violations, [], label);
    return { label, violations };
}

async function ready(page) {
    await page.waitForFunction(() => [...document.images].every(img => img.complete));
    await page.evaluate(() => document.fonts.ready);
}

async function makerPreview(browser, reports, file, expected) {
    const { server, details } = previewFile(file);
    assert.equal(details.fileDigest, expected);
    await new Promise(resolve => server.once("listening", resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const context = await browser.createBrowserContext();
    try {
        const page = await context.newPage();
        await page.setViewport(viewport);
        const requests = [], errors = [];
        page.on("request", req => requests.push(req.url()));
        page.on("requestfailed", req => errors.push(req.url()));
        page.on("response", res => { if (res.status() >= 400) errors.push(`${res.status()} ${res.url()}`); });
        for (const mode of ["dark", "light"]) {
            await page.goto(`${base}/${mode}.html`, { waitUntil: "networkidle0" });
            await ready(page);
            const candidate = ".theme-sample[data-os-look]";
            assert.ok(requests.includes(`${base}/desktop/sky-${mode}.png`));
            await page.focus(`${candidate} .os-apps button`);
            assert.equal(await page.$eval(`${candidate} .os-apps button`, node => getComputedStyle(node).outlineStyle), "solid");
            reports.push(await axe(page, `maker-${mode}`));
            // The text sits on actual opaque pixels. Wallpaper compositing is
            // irrelevant to the luminance of that backing, even at 0/255.
            const ratio = await page.$eval(`${candidate} .os-blank`, node => {
                const rgb = css => css.match(/[\d.]+/g).map(Number);
                const lum = color => rgb(color).slice(0, 3).map(x => x / 255)
                    .map(x => x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4)
                    .reduce((sum, x, i) => sum + x * [.2126, .7152, .0722][i], 0);
                const back = getComputedStyle(node).backgroundColor;
                const ratio = fg => {
                    const colors = [lum(getComputedStyle(fg).color), lum(back)].sort((a, b) => b - a);
                    return (colors[0] + .05) / (colors[1] + .05);
                };
                return { alpha: rgb(back)[3] ?? 1, contrast: [...node.querySelectorAll("h2,p,.os-kicker")].map(ratio) };
            });
            assert.equal(ratio.alpha, 1);
            const shot = await page.screenshot({ encoding: "base64" });
            const painted = await page.$eval(`${candidate} .os-blank`, async (node, screenshot) => {
                const bytes = Uint8Array.from(atob(screenshot), c => c.charCodeAt(0));
                const image = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
                const canvas = document.createElement("canvas");
                canvas.width = 1; canvas.height = 1;
                const box = node.getBoundingClientRect();
                const ctx = canvas.getContext("2d");
                ctx.drawImage(image, Math.round(box.right - 12), Math.round(box.top + box.height / 2), 1, 1, 0, 0, 1, 1);
                image.close();
                return { pixel: [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3),
                    css: getComputedStyle(node).backgroundColor.match(/\d+/g).slice(0, 3).map(Number) };
            }, shot);
            assert.ok(painted.pixel.every((channel, i) => Math.abs(channel - painted.css[i]) <= 1), JSON.stringify(painted));
            assert.ok(ratio.contrast.every(value => value >= 4.5), `Glass ${mode} contrast ${JSON.stringify(ratio)}`);
            await capture(page, `agent-os-glass-preview-${mode}`);
        }
        assert.ok(requests.every(url => url.startsWith(base)));
        assert.deepEqual(errors, []);
    } finally { await context.close(); await new Promise(resolve => server.close(resolve)); }
}

async function fetcher(base, page) {
    const cookies = await page.browserContext().cookies();
    const cookie = cookies.map(({ name, value }) => `${name}=${value}`).join("; ");
    return (route, { method = "GET", data, origin = new URL(base).origin, bearer } = {}) => fetch(base + route, { method,
        headers: { ...(bearer ? { authorization: `Bearer ${bearer}` } : { cookie }), ...(data ? { origin, "content-type": "application/json" } : {}) },
        body: data ? JSON.stringify(data) : undefined });
}

async function choose(page, button, digest, { fail = false, personalize = false } = {}) {
    await page.click(button);
    await page.waitForFunction(() => !document.getElementById("os-appearance-stage").disabled && document.querySelectorAll("#os-appearance-choices option").length > 1);
    await page.select("#os-appearance-choices", digest);
    if (personalize) {
        await page.click("#os-appearance-dialog details summary");
        assert.equal(await page.$eval("#os-appearance-override-mode", node => node.value), "dark");
        await page.type("#os-appearance-accent", "#6579ff");
        await page.select("#os-appearance-override-mode", "light");
        await page.type("#os-appearance-density", "6");
    }
    await page.click("#os-appearance-stage");
    if (fail) {
        await page.waitForFunction(() => /asset|could not load/i.test(document.getElementById("os-appearance-status").textContent));
        assert.equal(await page.$("#os-appearance-confirm:not([hidden])"), null);
    } else {
        await page.waitForSelector("#os-appearance-confirm:not([hidden]):not(:disabled)", { visible: true });
        await page.focus("#os-appearance-confirm");
        await page.keyboard.press("Enter");
        await page.waitForFunction(() => document.getElementById("os-appearance-status").textContent.startsWith("Appearance saved"));
    }
    await page.keyboard.press("Escape");
    await page.waitForSelector("#os-appearance-dialog[open]", { hidden: true });
}

async function chooseViaApi(request, scope, bundle) {
    const target = `${api}/${scope}`;
    const state = await (await request(target)).json();
    const staged = await request(target + "/preview", { method: "POST", data: { revision: state.revision, action: "activate", bundle, overrides: neutral() } });
    assert.equal(staged.status, 200, await staged.clone().text());
    const { ticket } = await staged.json();
    const commit = await request(target, { method: "PUT", data: { revision: state.revision, action: "commit", ticket } });
    assert.equal(commit.status, 200, await commit.clone().text());
    return (await commit.json()).current;
}

async function login(page, base, mode, size = viewport) {
    await page.evaluateOnNewDocument(value => localStorage.setItem("structured-ai-theme", value), mode);
    await page.setViewport(size);
    await page.goto(`${base}/desktop.html`, { waitUntil: "load" });
    await page.waitForSelector("#consolePassword", { visible: true });
    await page.type("#consolePassword", password);
    await page.click("#consoleLoginButton");
    await page.waitForSelector("#os-appearance-open:not([hidden])", { visible: true });
}

async function actualDesktop(browser, base, glassDigest, orchard, reports) {
    const context = await browser.createBrowserContext();
    try {
        const page = await context.newPage();
        page.setDefaultTimeout(9000);
        const assetRequests = [], errors = [];
        let failAssets = false;
        await page.setRequestInterception(true);
        page.on("request", req => {
            const url = new URL(req.url());
            if (url.origin !== new URL(base).origin) { errors.push(req.url()); return req.abort("failed"); }
            if (url.pathname.includes("/appearance/") && url.pathname.endsWith(".png")) {
                assetRequests.push(url.pathname);
                if (failAssets) return req.abort("failed");
            }
            return req.continue();
        });
        page.on("pageerror", error => errors.push(error.message));
        page.on("response", res => {
            if (!failAssets && res.url().includes("/files/") && res.status() >= 400) errors.push(`${res.status()} ${res.url()}`);
        });
        await login(page, base, "dark");
        const request = await fetcher(base, page);
        const target = `${api}/desktop`;
        assert.equal((await request(target, { bearer: token })).status, 403);
        assert.equal((await fetch(`${base}${target}`)).status, 401);
        assert.equal((await request(`${api}/project/does-not-exist`)).status, 404);
        const stateBeforeActivation = await (await request(target)).json();
        assert.equal(stateBeforeActivation.current, null);
        assert.ok(stateBeforeActivation.catalog.some(row => row.digest === orchard.digest));
        assert.ok(stateBeforeActivation.catalog.every(row => !Object.hasOwn(row, "importReview")));
        assert.equal((await request(`${target}/preview`, { method: "POST", origin: "https://unrelated.invalid", data: {} })).status, 403);
        failAssets = true;
        await choose(page, "#os-appearance-open", glassDigest, { fail: true });
        assert.equal((await (await request(target)).json()).current, null);
        failAssets = false;
        await choose(page, "#os-appearance-open", glassDigest, { personalize: true });
        await page.waitForSelector("body[data-os-look]");
        await ready(page);
        const desktop = (await (await request(target)).json()).current;
        assert.deepEqual(desktop.overrides, { light: { "density.decorative": 6 }, dark: { "accent.decoration": "#6579ff" } });
        const image = desktop.assets.find(row => row.id === "sky-dark");
        assert.ok(assetRequests.includes(`${prefix}${image.href}`));
        const asset = await request(image.href);
        assert.equal(asset.headers.get("cache-control"), "private, no-store");
        assert.equal(asset.headers.get("cross-origin-resource-policy"), "same-origin");
        assert.equal(asset.headers.get("x-content-type-options"), "nosniff");
        assert.equal((await request(image.href.replace("/desktop/", `/${a}/`))).status, 404);
        assert.equal((await request(image.href, { bearer: token })).status, 403);
        await capture(page, "agent-os-glass-desktop-dark");
        reports.push(await axe(page, "desktop-dark"));
        const launcher = "#os-projects .os-project-open";
        await page.waitForFunction(() => document.querySelectorAll("#os-projects .os-project-open").length === 2);
        await (await page.$$(launcher))[0].click();
        await page.waitForSelector('.os-window[aria-labelledby]:has([aria-label="Close Project Aurora"])');
        await choose(page, '.os-window:has([aria-label="Close Project Aurora"]) .os-appearance-project', orchard.digest);
        const projectA = (await (await request(`${api}/${a}`)).json()).current;
        assert.equal(projectA.bundle, orchard.digest);
        assert.equal(await page.$eval("body", node => node.dataset.osLook), desktop.mountId);
        await chooseViaApi(request, b, glassDigest);
        await (await page.$$(launcher))[1].click();
        const first = '.os-window:has([aria-label="Close Project Aurora"])';
        const second = '.os-window:has([aria-label="Close Project Meridian"])';
        await page.waitForSelector(`${second} .os-pane[data-os-look]`);
        await page.focus(`${second} .os-title`);
        await page.keyboard.down("Shift");
        for (let i = 0; i < 18; i++) await page.keyboard.press("ArrowRight");
        await page.keyboard.up("Shift");
        assert.equal(await page.$eval(`${first} .os-pane`, node => getComputedStyle(node.querySelector(".os-theme-pane-content")).backgroundColor), "rgb(34, 34, 33)");
        assert.equal(await page.$eval(`${second} .os-pane`, node => getComputedStyle(node.querySelector(".os-theme-pane-content")).backgroundColor), "rgb(16, 20, 34)");
        assert.equal(await page.$eval("body", node => node.dataset.osLook), desktop.mountId);
        await page.$eval(".os-launcher", node => { node.scrollTop = 0; });
        await capture(page, "agent-os-glass-two-projects");
        const cdp = await page.createCDPSession();
        await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "forced-colors", value: "active" }] });
        assert.equal(await page.$eval("body", node => getComputedStyle(node).getPropertyValue("--os-theme-wallpaper")), "");
        assert.equal(await page.$eval(".os-wallpaper", node => getComputedStyle(node).backgroundImage), "none");
        assert.equal(await page.$eval(".os-title .os-close .os-control-icon", node => getComputedStyle(node).display), "none");
        await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
        assert.equal(await page.$eval(".os-kicker", node => getComputedStyle(node, "::before").transitionDuration), "0s");
        const denied = await request("/api/projects/theme-meridian", { method: "DELETE", data: {} });
        assert.ok([200, 204].includes(denied.status), await denied.text());
        const meridian = `/api/agent-os/v1/appearance/${b}`;
        assert.equal((await request(meridian)).status, 404);
        await page.click('#os-apps [data-built-in="built-in:notes"]');
        const draft = ".os-notes textarea:not([disabled])";
        await page.waitForSelector(draft);
        await page.type(draft, "Unsaved fixture note survives appearance reset");
        const count = await page.$$eval(".os-window", rows => rows.length);
        await page.click("#os-appearance-reset");
        await page.waitForFunction(() => document.querySelector("#os-appearance-notice").textContent.includes("Built-in appearance restored"));
        assert.equal(await page.$$eval(".os-window", rows => rows.length), count);
        assert.equal(await page.$("body[data-os-look],.os-pane[data-os-look]"), null);
        assert.equal(await page.$eval(draft, node => node.value), "Unsaved fixture note survives appearance reset");
        assert.deepEqual(errors, []);
    } finally { await context.close(); }
}

async function paintedChromeContrast(page, mode) {
    // Black and white survive saturation unchanged and bound the RGB of what
    // the blur can sample. Check actual Chrome pixels, not just computed styles.
    const readings = [];
    for (const tone of [0, 255]) {
        await page.$eval(".os-wallpaper", async (node, tone) => {
            node.style.background = `rgb(${tone}, ${tone}, ${tone})`;
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        }, tone);
        const shot = await page.screenshot({ encoding: "base64" });
        const pixels = await page.evaluate(async screenshot => {
            const bytes = Uint8Array.from(atob(screenshot), c => c.charCodeAt(0));
            const image = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
            const canvas = document.createElement("canvas");
            canvas.width = canvas.height = 1;
            const ctx = canvas.getContext("2d", { willReadFrequently: true });
            const pixel = (x, y) => {
                ctx.clearRect(0, 0, 1, 1);
                ctx.drawImage(image, Math.round(x), Math.round(y), 1, 1, 0, 0, 1, 1);
                return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3);
            };
            const lum = color => color.map(x => x / 255).map(x => x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4)
                .reduce((sum, x, i) => sum + x * [.2126, .7152, .0722][i], 0);
            const cases = [["#os-search", 9, "::placeholder"], [".os-launch-entry", 12],
                [".os-title .os-close", 8], [".os-taskbar button", 6, ".os-task-state"]];
            const controls = cases.map(([selector, inset, content]) => {
                const node = document.querySelector(selector);
                const rect = node.getBoundingClientRect();
                const ink = content?.startsWith(".") ? getComputedStyle(node.querySelector(content)) : getComputedStyle(node, content);
                const rgb = pixel(rect.right - inset, (rect.top + rect.bottom) / 2);
                const pair = [lum(rgb), lum(ink.color.match(/\d+/g).slice(0, 3).map(Number))].sort((a, b) => b - a);
                return { selector, rgb, ratio: (pair[0] + .05) / (pair[1] + .05) };
            });
            const perimeter = [pixel(1, 1), pixel(innerWidth - 2, innerHeight - 2)];
            image.close();
            return { controls, perimeter };
        }, shot);
        assert.deepEqual(pixels.perimeter, [[tone, tone, tone], [tone, tone, tone]], `${mode} perimeter`);
        assert.ok(pixels.controls.every(({ ratio }) => ratio >= 4.5), JSON.stringify({ mode, tone, ...pixels }));
        readings.push(pixels.controls);
    }
    assert.notDeepEqual(readings[0][0].rgb, readings[1][0].rgb, "search has to transmit the backdrop");
    console.log(`${mode} floating-control min contrast: ${Math.min(...readings.flat().map(({ ratio }) => ratio)).toFixed(2)}:1`);
    await page.$eval(".os-wallpaper", node => node.style.removeProperty("background"));
}

async function projectChrome(browser, base, bundle, reports) {
    const context = await browser.createBrowserContext();
    try {
        const page = await context.newPage();
        await login(page, base, "dark");
        await choose(page, "#os-appearance-open", bundle);
        for (const [width, height] of [[1420, 900], [360, 820]]) for (const mode of ["dark", "light"]) {
            const size = { width, height, deviceScaleFactor: 1, isMobile: width === 360, hasTouch: width === 360 };
            await page.setViewport(size);
            await page.evaluate(mode => globalThis.StructuredAiTheme.set(mode), mode);
            await page.waitForFunction(mode => document.documentElement.dataset.theme === mode, {}, mode);
            await page.waitForSelector("body[data-os-look]");
            await page.waitForSelector("#os-projects .os-project-open");
            const head = await page.$eval(".os-top", node => {
                const search = node.querySelector("#os-search").getBoundingClientRect();
                const header = node.getBoundingClientRect();
                const actions = [...node.querySelectorAll('.os-header-actions :is(button:not([hidden]),a)')];
                const centers = actions.map(el => { const box = el.getBoundingClientRect(); return (box.top + box.bottom) / 2; });
                return { oneRow: Math.max(...centers) - Math.min(...centers) <= 1, offset: Math.abs((search.left + search.right - header.left - header.right) / 2),
                    console: new URL(node.querySelector(".os-console-link").href).pathname,
                    hits: [...node.querySelectorAll('a,button:not([hidden]),input')].map(el => el.getBoundingClientRect().height) };
            });
            if (width === 1420) assert.ok(head.offset <= 1 && head.oneRow, JSON.stringify(head));
            assert.equal(head.console, `${prefix}/console`);
            assert.ok(head.hits.every(height => height >= 44), JSON.stringify(head));
            await page.focus(".os-brand");
            for (const selector of ["#os-search", "#os-theme", "#os-appearance-open", "#os-appearance-reset", ".os-console-link"]) {
                await page.keyboard.press("Tab");
                assert.equal(await page.evaluate(selector => document.activeElement.matches(selector), selector), true, selector);
            }
            await page.type("#os-search", "Aurora");
            await page.waitForFunction(() => document.querySelectorAll("#os-projects .os-project-open").length === 1 && !document.querySelector("#os-apps button"));
            const project = '#os-projects .os-project-open';
            await page.click(project);
            await page.waitForSelector(`${project}[aria-current="true"]`);
            await page.waitForSelector('.os-window.is-active .os-project-workspace');
            await page.$eval("#os-search", node => { node.value = ""; node.dispatchEvent(new Event("input", { bubbles: true })); });
            await page.waitForSelector('#os-apps [data-built-in="built-in:welcome"]');
            await page.waitForSelector(`${project}[aria-current="true"]`);
            await page.waitForSelector("#os-cards button");
            await ready(page);
            const treatment = await page.evaluate(() => {
                const style = selector => getComputedStyle(document.querySelector(selector));
                const wallpaper = document.querySelector('.os-wallpaper').getBoundingClientRect();
                const chrome = [".os-top", ".os-launcher", ".os-workspace", ".os-windows", ".os-dock", ".os-taskbar"];
                const controls = ["#os-search", ".os-top .os-brand", ".os-launch-entry", ".os-title .os-min", ".os-title .os-close", ".os-taskbar button"];
                return {
                    wallpaper: [wallpaper.x, wallpaper.y, wallpaper.width, wallpaper.height], source: style(".os-wallpaper").backgroundImage,
                    cover: style(".os-wallpaper").backgroundSize, chrome: chrome.map(selector => [style(selector).backgroundColor, style(selector).backgroundImage]),
                    controls: controls.map(selector => [style(selector).backdropFilter, style(selector).borderRadius]),
                    size: controls.slice(-3).map(selector => document.querySelector(selector).getBoundingClientRect().height),
                    icon: style(".os-title .os-close .os-control-icon").display
                };
            });
            assert.deepEqual(treatment.wallpaper, [0, 0, width, height]);
            assert.ok(treatment.source.includes(`/sky-${mode}.png`), treatment.source);
            assert.equal(treatment.cover, "cover");
            assert.deepEqual(treatment.chrome, Array(6).fill(["rgba(0, 0, 0, 0)", "none"]));
            assert.ok(treatment.controls.every(([blur]) => blur === "blur(24px) saturate(1.45)"), JSON.stringify(treatment));
            assert.deepEqual(treatment.controls.map(([, radius]) => radius), ["999px", "999px", "14px", "50%", "50%", "999px"]);
            assert.ok(treatment.size.every(height => height >= 44));
            assert.equal(treatment.icon, "block");
            if (width === 1420) await paintedChromeContrast(page, mode);
            const label = `glass-project-${width}-${mode}`;
            reports.push(await axe(page, label));
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true, label);
            await page.evaluate(() => { window.scrollTo(0, 0); document.querySelector(".os-launcher").scrollTop = 0; });
            await page.mouse.move(width - 1, 0);
            if (out) {
                if (width === 360) {
                    // Paint the complete narrow page in one viewport, avoiding tiled backdrop artifacts.
                    const fullHeight = await page.evaluate(() => document.documentElement.scrollHeight);
                    await page.setViewport({ ...size, height: fullHeight });
                    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
                }
                await page.screenshot({ path: path.join(out, `${label}.png`), captureBeyondViewport: false });
                await page.setViewport(size);
            }
            const window = ".os-window:has(.os-close[aria-label=\"Close Project Aurora\"])";
            const task = '.os-taskbar [data-window-title="Project Aurora"]';
            if (width === 1420) {
                await page.click(`${window} .os-max`);
                await page.waitForSelector(`${window}.is-max [aria-label="Restore Project Aurora"]`);
                assert.equal(await page.$eval(`${window} .os-restore-shape`, node => getComputedStyle(node).display), "inline");
                await page.click(`${window} .os-max`);
                await page.waitForSelector(`${window}:not(.is-max) [aria-label="Maximize Project Aurora"]`);
            }
            await page.click(`${window} .os-min`);
            await page.waitForSelector(`${window}[hidden]`);
            await page.click(task);
            await page.waitForSelector(`${window}.is-active:not([hidden])`);
            await page.click(task);
            await page.waitForSelector(`${window}[hidden]`);
            await page.click(task);
            await page.waitForSelector(`${window}.is-active:not([hidden])`);
            await page.click(`${window} .os-close`);
            await page.waitForFunction(() => !document.querySelector(".os-launcher [aria-current=true]"));
            await page.click("#os-theme");
            assert.notEqual(await page.evaluate(() => globalThis.StructuredAiTheme.get()), mode);
        }
    } finally { await context.close(); }
}

async function mobile(browser, base, bundle, reports) {
    const context = await browser.createBrowserContext();
    try {
        const page = await context.newPage();
        await login(page, base, "light", { width: 360, height: 820, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
        await choose(page, "#os-appearance-open", bundle);
        reports.push(await axe(page, "mobile-light"));
        await page.waitForSelector("#os-projects .os-project-open");
        await page.click("#os-projects .os-project-open");
        await page.waitForSelector(".os-window.is-active .os-project-workspace");
        await page.evaluate(scaleText, 2);
        const zoom = await page.evaluate(layoutFindings);
        assert.deepEqual(zoom, { ...zoom, hOverflow: false, offRight: [], clipped: [] });
        await page.$eval(".os-title", node => node.scrollIntoView({ block: "start" }));
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
        await capture(page, "agent-os-glass-mobile-200pct");
        await page.click(".os-title .os-close");
        await page.reload({ waitUntil: "load" });
        await page.waitForSelector("body[data-os-look]");
        await page.click("#os-appearance-open");
        await page.waitForSelector("#os-appearance-dialog[open]");
        await page.$eval("#os-appearance-dialog details", node => { node.open = false; });
        await page.waitForFunction(() => !document.getElementById("os-appearance-stage").disabled);
        await page.evaluate(scaleText, 2);
        const dialogZoom = await page.evaluate(layoutFindings);
        assert.deepEqual(dialogZoom, { ...dialogZoom, hOverflow: false, offRight: [], clipped: [] });
        assert.equal(await page.$eval("#os-appearance-dialog", node => node.scrollWidth <= node.clientWidth + 1), true);
        reports.push(await axe(page, "mobile-dialog-200pct"));
        await capture(page, "agent-os-glass-chooser-mobile");
    } finally { await context.close(); }
}

async function main() {
    const reports = [], puppeteer = harness.loadModule(["puppeteer-core"]), chrome = harness.findBrowser();
    assert.ok(puppeteer && chrome);
    const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agent-os-theme-browser-")));
    const orchard = fixture(path.join(temp, "orchard"));
    const imports = [glass, path.join(temp, "orchard")].map((source, i) => {
        const file = path.join(temp, `theme-${i}.aostheme`);
        const receipt = path.join(temp, `review-${i}.json`);
        const details = packFile(source, file);
        reviewFile(file, details.fileDigest, `fixture-review-${i}`, receipt);
        return { ...details, file, receipt };
    });
    const [reference, candidate] = imports;
    const glassDigest = reference.bundleDigest;
    assert.equal(candidate.bundleDigest, orchard.digest);
    if (out) fs.mkdirSync(out, { recursive: true });
    const notesCatalog = path.join(temp, "notes-catalog");
    catalog.register(notesCatalog, example, { actor: "fixture", correlationId: "desktop-themes" });
    Object.assign(process.env, { AGENT_CONSOLE_PASSWORD_REQUIRED: "true", AGENT_CONSOLE_PASSWORD: password, AGENT_OS_ENABLE_DESKTOP_THEMES: "1",
        AGENT_OS_ENABLE_NOTES: "1", AGENT_OS_DECLARATIVE_CATALOG: notesCatalog, CONSOLE_BASE_PATH: prefix });
    let app, browser, root;
    try {
        app = await harness.bootApp(token, { seedDataHome(home) {
            process.env.PROJECTS_ROOT = path.join(home, "fixture-projects");
            root = path.join(home, "agent-os-appearance");
            for (const imported of imports) admitFile(imported.file, imported.fileDigest, imported.receipt, root);
        } });
        const base = app.base + prefix;
        for (const [id, name] of [["theme-aurora", "Project Aurora"], ["theme-meridian", "Project Meridian"]]) {
            const response = await fetch(`${base}/api/projects`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
                body: JSON.stringify({ id, name, folder: id, createIfMissing: true, autoStart: false }) });
            assert.equal(response.status, 201, await response.text());
        }
        browser = await harness.launch(puppeteer, chrome);
        await makerPreview(browser, reports, reference.file, reference.fileDigest);
        await actualDesktop(browser, base, glassDigest, orchard, reports);
        await projectChrome(browser, base, glassDigest, reports);
        await mobile(browser, base, glassDigest, reports);
        disposition(glassDigest, "delisted", root);
        if (out) fs.writeFileSync(path.join(out, "agent-os-themes-a11y.json"), JSON.stringify(reports, null, 2));
        console.log(JSON.stringify(reports));
        console.log("Desktop theme Chrome checks passed");
    } finally { await browser?.close(); await app?.close(); fs.rmSync(temp, { recursive: true, force: true }); }
}

if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
