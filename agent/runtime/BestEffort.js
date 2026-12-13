"use strict";

/*
|--------------------------------------------------------------------------
| Best-effort operations (plan D9)
|--------------------------------------------------------------------------
|
| Cleanup whose failure leaves nothing to report or undo: a file that is
| already gone, a process that already exited, a socket the peer closed, a
| file system without POSIX modes. Each helper swallows exactly that one
| kind of failure, documented once here, instead of an empty catch in
| every caller. Failures that matter are logged where they happen.
|--------------------------------------------------------------------------
*/

const fs = require("fs");


/* true when the file was removed */
function removeFile(file) {

    try {
        fs.unlinkSync(file);
        return true;
    } catch {
        return false; /* already gone or locked: the next sweep retries */
    }
}


function setMode(target, mode) {

    try {
        fs.chmodSync(target, mode);
    } catch {
        /* file systems without POSIX modes (Windows ACLs) keep their own */
    }
}


/* Remove only an empty directory, never its contents. */
function removeEmptyDirectory(directory) {
    try {
        fs.rmdirSync(directory);
        return true;
    } catch {
        return false; /* disappeared or gained contents */
    }
}


/* true when the signal was sent */
function kill(child, signal) {

    try {
        return Boolean(child) && child.kill(signal) !== false;
    } catch {
        return false; /* the process is already gone */
    }
}


/* ends a writable (a response, a pipe) the peer may have closed already */
function end(stream) {

    try {
        if (stream) stream.end();
    } catch {
        /* the peer went away first */
    }
}


function destroy(stream) {

    try {
        if (stream) stream.destroy();
    } catch {
        /* already destroyed */
    }
}


/* JSON.parse with a fallback for text that is not JSON */
function parseJson(text, fallback = null) {

    try {
        return JSON.parse(text);
    } catch {
        return fallback;
    }
}


/* the real path, or the textual one for a path that does not exist (yet) */
function realpath(target) {

    try {
        return fs.realpathSync(target);
    } catch {
        return target;
    }
}


/* an event for observers only: the caller works the same without the bus */
function emit(type, payload) {

    try {
        require("../events").emit(type, payload);
    } catch {
        /* the bus is unavailable (a bare script) */
    }
}


/* a promise whose rejection is handled elsewhere (raced, or reported by
   the code that awaits it): only the unhandled-rejection warning goes */
function observed(promise) {

    promise.catch(() => undefined); /* see above: handled where it is awaited */
    return promise;
}


/* awaits a cleanup promise (close, rm, chmod) whose rejection says nothing */
async function settle(promise) {

    try {
        return await promise;
    } catch {
        return undefined; /* already closed or removed */
    }
}


module.exports = {
    removeFile,
    removeEmptyDirectory,
    setMode,
    kill,
    end,
    destroy,
    parseJson,
    realpath,
    emit,
    settle,
    observed
};
