"use strict";

const assert = require("assert/strict");
const fs = require("node:fs");
const { createHash } = require("node:crypto");
const path = require("path");

function wavFixture(seconds) {
    const rate = 8000;
    const sampleBytes = 2;
    const bytes = Buffer.alloc(44 + seconds * rate * sampleBytes);
    bytes.write("RIFF", 0);
    bytes.writeUInt32LE(bytes.length - 8, 4);
    bytes.write("WAVEfmt ", 8);
    bytes.writeUInt32LE(16, 16);
    bytes.writeUInt16LE(1, 20);
    bytes.writeUInt16LE(1, 22);
    bytes.writeUInt32LE(rate, 24);
    bytes.writeUInt32LE(rate * sampleBytes, 28);
    bytes.writeUInt16LE(sampleBytes, 32);
    bytes.writeUInt16LE(16, 34);
    bytes.write("data", 36);
    bytes.writeUInt32LE(bytes.length - 44, 40);
    return bytes; // silence: tests playback mechanics, not output hardware
}

async function checkAudio({ page, files, clickFile, fileImage, isLogbook, reopen }) {
    const downloadRequests = [];
    const capture = request => {
        const url = new URL(request.url());
        if (url.pathname === "/api/files/download") downloadRequests.push(url.searchParams.get("path"));
    };
    page.on("request", capture);
    await clickFile("oversize.wav");
    await page.waitForFunction(selector => document.querySelector(`${selector} .os-file-content`)?.textContent.includes("up to 2 MiB"), {}, files);
    assert.deepEqual(downloadRequests, []);
    await clickFile("unavailable.wav");
    await page.waitForFunction(selector => document.querySelector(`${selector} .os-file-content`)?.textContent.startsWith("Audio unavailable"), {}, files);
    await clickFile("preview.wav");
    const player = `${files} audio`;
    await page.waitForFunction(selector => document.querySelector(selector)?.readyState >= HTMLMediaElement.HAVE_METADATA, {}, player);
    const media = await page.$eval(player, audio => ({ duration: audio.duration, paused: audio.paused, url: audio.src }));
    assert.equal(media.duration, isLogbook ? 3 : 4);
    assert.equal(media.paused, true);
    assert.match(media.url, /^blob:/);
    await page.$eval(player, async audio => { await audio.play(); });
    await page.waitForFunction(selector => document.querySelector(selector)?.currentTime > 0, {}, player);
    await page.$eval(player, audio => { audio.pause(); audio.currentTime = 1.25; });
    await page.waitForFunction(selector => {
        const audio = document.querySelector(selector);
        return audio?.paused && !audio.seeking && audio.currentTime === 1.25;
    }, {}, player);
    assert.deepEqual(downloadRequests, ["preview-fixture/unavailable.wav", "preview-fixture/preview.wav"]);
    const prepare = `${files} .os-file-download button:not([hidden])`;
    const preparedRequest = page.waitForRequest(request => new URL(request.url()).pathname === "/api/files/download" && Boolean(request.headers()["x-agent-os-preview-sha256"]));
    await page.locator(prepare).click();
    const prepared = await preparedRequest;
    const expected = createHash("sha256").update(wavFixture(isLogbook ? 3 : 4)).digest("hex");
    assert.equal(prepared.headers()["x-agent-os-preview-sha256"], expected);
    await page.waitForFunction(sel => document.querySelector(`${sel} .os-download-note`)?.textContent.includes("Matches the audio preview file"), {}, files);
    page.off("request", capture);
    if (fileImage && isLogbook) {
        await page.click('[aria-label="Maximize Logbook"]');
        await page.$eval(`${files} .os-file-download`, node => node.scrollIntoView({ block: "center", behavior: "instant" }));
        await page.screenshot({ path: path.join(path.dirname(fileImage), "agent-os-audio-reviewed-copy.png"), captureBeyondViewport: false });
        await page.$eval(player, node => node.scrollIntoView({ block: "center" }));
        await page.screenshot({ path: path.join(path.dirname(fileImage), "agent-os-audio.png"), fullPage: true });
        await page.click('[aria-label="Restore Logbook"]');
    }
    await page.$eval(player, audio => { void audio.play(); });
    const minimizeLabel = isLogbook ? "Minimize Logbook" : "Minimize Calendar";
    await page.click(`[aria-label="${minimizeLabel}"]`);
    const parked = await page.$("article[hidden] .os-project-files audio");
    assert.ok(parked && await parked.evaluate(audio => audio.paused));
    await reopen();
    return media.url;
}

async function checkVideo({ page, files, clickFile, fileImage }) {
    await clickFile("unavailable.webm");
    await page.waitForFunction(selector => document.querySelector(`${selector} .os-file-content`)?.textContent.startsWith("Video unavailable"), {}, files);
    await clickFile("preview.webm");
    const video = `${files} video[controls]`;
    await page.waitForSelector(video);
    const before = await page.$eval(video, el => ({ paused: el.paused, src: el.src, dimensions: [el.videoWidth, el.videoHeight], duration: el.duration }));
    assert.equal(before.paused, true);
    assert.match(before.src, /^blob:/);
    assert.deepEqual(before.dimensions, [192, 108]);
    assert.equal(before.duration, 4);
    await page.$eval(video, async el => { await el.play(); });
    await page.waitForFunction(selector => document.querySelector(selector)?.currentTime > 0, {}, video);
    await page.$eval(video, el => { el.pause(); el.currentTime = 2.1; });
    await page.waitForFunction(selector => {
        const el = document.querySelector(selector);
        return el?.paused && !el.seeking && Math.abs(el.currentTime - 2.1) < 0.01;
    }, {}, video);
    if (fileImage) {
        await page.click('[aria-label="Maximize Logbook"]');
        await page.$eval(".os-window.is-active .os-project-activity", panel => { panel.open = false; });
        await page.$eval(video, node => {
            const pane = node.closest(".os-pane");
            pane.scrollTop += node.getBoundingClientRect().top - pane.getBoundingClientRect().top - 70;
        });
        await page.waitForFunction(selector => {
            const el = document.querySelector(selector);
            const video = el.getBoundingClientRect();
            const pane = el.closest(".os-pane").getBoundingClientRect();
            return video.top >= pane.top && video.bottom <= pane.bottom;
        }, {}, video);
        await page.screenshot({ path: path.join(path.dirname(fileImage), "agent-os-video.png"), captureBeyondViewport: false });
        await page.click('[aria-label="Restore Logbook"]');
        await page.$eval(".os-window.is-active .os-project-activity", panel => { panel.open = true; });
    }
    return before.src;
}

function seedWebp(folder) {
    const assets = path.resolve(__dirname, "../../test/agent-os/fixtures");
    for (const name of ["preview-lossy.webp", "preview-lossless.webp"]) fs.copyFileSync(path.join(assets, name), path.join(folder, name));
    const original = fs.readFileSync(path.join(assets, "preview-lossy.webp"));
    const pixels = Buffer.from(original);
    pixels.writeUInt16LE(4096, 26);
    pixels.writeUInt16LE(4096, 28);
    fs.writeFileSync(path.join(folder, "excess-pixels.webp"), pixels);
    const extended = Buffer.from(original);
    extended.write("VP8X", 12, "ascii");
    fs.writeFileSync(path.join(folder, "unavailable.webp"), extended);
    const incomplete = Buffer.from(original.subarray(0, 30));
    incomplete.writeUInt32LE(incomplete.length - 8, 4);
    incomplete.writeUInt32LE(10, 16);
    fs.writeFileSync(path.join(folder, "incomplete.webp"), incomplete);
}

async function checkWebp({ page, files, clickFile, fileImage }) {
    const preview = `${files} .os-file-content`;
    for (const name of ["unavailable.webp", "excess-pixels.webp"]) {
        await clickFile(name);
        await page.waitForFunction(selector => document.querySelector(selector)?.textContent.startsWith("Image unavailable"), {}, preview);
        assert.equal(await page.$(`${preview} img`), null);
    }
    await clickFile("incomplete.webp");
    await page.waitForFunction(selector => document.querySelector(selector)?.textContent.startsWith("This image could not be decoded"), {}, preview);
    assert.equal(await page.$(`${preview} img`), null);
    for (const name of ["preview-lossy.webp", "preview-lossless.webp"]) {
        await clickFile(name);
        await page.waitForFunction((selector, expected) => {
            const image = document.querySelector(`${selector} img`);
            return image?.alt === expected && image.naturalWidth === 132 && image.naturalHeight === 88;
        }, {}, preview, name);
        assert.match(await page.$eval(`${preview} img`, img => img.src), /^data:image\/webp;base64,/);
    }
    const zoom = await page.waitForFunction(selector => [...document.querySelectorAll(`${selector} button`)].find(button => button.textContent === "Zoom image"), {}, preview);
    try { await zoom.asElement().click(); } finally { await zoom.dispose(); }
    assert.equal(await page.$eval(`${preview} img`, img => img.style.width), "264px");
    if (fileImage) {
        await page.click('[aria-label="Maximize Logbook"]');
        await page.$eval(preview, node => node.scrollIntoView({ block: "center", behavior: "instant" }));
        await page.waitForFunction(selector => {
            const image = document.querySelector(`${selector} img`);
            const bounds = image.getBoundingClientRect();
            const visible = image.closest(".os-pane").getBoundingClientRect();
            return bounds.top >= visible.top && bounds.bottom <= visible.bottom && bounds.left >= visible.left && bounds.right <= visible.right;
        }, {}, preview);
        await page.screenshot({ path: path.join(path.dirname(fileImage), "agent-os-webp.png"), captureBeyondViewport: false });
        await page.click('[aria-label="Restore Logbook"]');
    }
}

module.exports = { wavFixture, checkAudio, checkVideo, seedWebp, checkWebp };
