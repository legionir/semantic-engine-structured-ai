"use strict";

const assert = require("assert/strict");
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
    page.off("request", capture);
    if (fileImage && isLogbook) {
        await page.click('[aria-label="Maximize Logbook"]');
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
    await clickFile("preview.jpg");
    assert.equal(await page.evaluate(url => window.revokedPreviewUrls.includes(url), before.src), true);
}

module.exports = { wavFixture, checkAudio, checkVideo };
