"use strict";

/*
|--------------------------------------------------------------------------
| Preview: which local ports may be opened, and which are listening
|--------------------------------------------------------------------------
|
| PREVIEW_PORTS is a list of ports and ranges ("3000,5173,8000-8999").
| The console's own port and the tunnels' gateways are never a target,
| whatever the list says, so a preview can never loop back into the
| console.
|
| Listening ports come from /proc/net/tcp and /proc/net/tcp6 (Linux):
| sockets in the LISTEN state on a loopback or wildcard address. On
| another system the list is empty and a port can still be typed in.
|--------------------------------------------------------------------------
*/

const fs = require("fs");

const LIMITS = Object.freeze({ minPort: 1, maxPort: 65535, ranges: 64 });

const LISTEN_STATE = "0A";


/* "3000, 5173, 8000-8999" → [[3000,3000],[5173,5173],[8000,8999]]; throws on a bad entry */
function parseAllowlist(text) {

    const ranges = [];

    for (const part of String(text || "").split(/[\s,]+/).filter(Boolean)) {

        const match = /^(\d{1,5})(?:-(\d{1,5}))?$/.exec(part);

        if (!match) throw new Error(`"${part}" is not a port or a range like 8000-8999`);

        const low = Number(match[1]);
        const high = Number(match[2] || match[1]);

        if (low < LIMITS.minPort || high > LIMITS.maxPort || low > high) {
            throw new Error(`"${part}" is outside 1-65535 or reversed`);
        }

        ranges.push([low, high]);
    }

    if (ranges.length > LIMITS.ranges) throw new Error(`at most ${LIMITS.ranges} entries`);

    return ranges;
}


function validPort(value) {

    const port = Number(value);

    return Number.isInteger(port) && port >= LIMITS.minPort && port <= LIMITS.maxPort ? port : null;
}


/*
| allowed(port) → { ok } or { ok:false, error }. `reserved` is a function
| returning the ports that are never a target (the console, the gateways).
*/
function createPortPolicy({ allowlist, reserved }) {

    return function check(value) {

        const port = validPort(value);

        if (port === null) return { ok: false, error: "port must be a whole number from 1 to 65535" };
        if (reserved().has(port)) return { ok: false, error: `port ${port} is the console itself` };

        let ranges;

        try {
            ranges = parseAllowlist(allowlist());
        } catch (error) {
            return { ok: false, error: `PREVIEW_PORTS: ${error.message}` };
        }

        if (!ranges.some(([low, high]) => port >= low && port <= high)) {
            return { ok: false, error: `port ${port} is not in PREVIEW_PORTS` };
        }

        return { ok: true, port };
    };
}


/* "0100007F:0BB8" → { address: "127.0.0.1", port: 3000 } */
function decodeV4(hex) {

    const [addressHex, portHex] = hex.split(":");
    if (!addressHex) return null; /* a line this parser does not understand */
    const bytes = addressHex.match(/../g).map(byte => parseInt(byte, 16)).reverse();

    return { address: bytes.join("."), port: parseInt(portHex, 16) };
}


/* an IPv6 address is four little-endian 32-bit words */
function decodeV6(hex) {

    const [addressHex, portHex] = hex.split(":");
    if (!addressHex || addressHex.length < 8) return null; /* a line this parser does not understand */
    const words = addressHex.match(/.{8}/g).map(word => word.match(/../g).reverse().join(""));
    const groups = words.join("").match(/.{4}/g).map(group => group.replace(/^0+(?=.)/, ""));
    const full = groups.join(":");

    let address = full;

    if (full === "0:0:0:0:0:0:0:0") address = "::";
    else if (full === "0:0:0:0:0:0:0:1") address = "::1";
    else if (full.startsWith("0:0:0:0:0:ffff:")) {
        const tail = words[3].match(/../g).map(byte => parseInt(byte, 16));
        address = `::ffff:${tail.join(".")}`;
    }

    return { address, port: parseInt(portHex, 16) };
}


function reachableLocally(address) {

    return (
        address === "0.0.0.0" ||
        address === "::" ||
        address === "::1" ||
        address.startsWith("127.") ||
        address.startsWith("::ffff:127.")
    );
}


/* the text of /proc/net/tcp(6) → [{ address, port }] in the LISTEN state */
function parseProcNet(text, family) {

    const sockets = [];

    for (const line of String(text || "").split("\n").slice(1)) {

        const columns = line.trim().split(/\s+/);

        if (columns.length < 4 || columns[3] !== LISTEN_STATE) continue;

        const socket = family === 6 ? decodeV6(columns[1]) : decodeV4(columns[1]);
        if (socket) sockets.push(socket);
    }

    return sockets.filter(socket => reachableLocally(socket.address));
}


/*
| The listening ports, one entry per port with the addresses it is bound
| to: { detected: true, ports: [{ port, addresses }] }, or detected:false
| where /proc/net is not available.
*/
async function listening({ read = file => fs.promises.readFile(file, "utf8") } = {}) {

    const found = new Map();
    let detected = false;

    for (const [file, family] of [["/proc/net/tcp", 4], ["/proc/net/tcp6", 6]]) {

        let text;

        try {
            text = await read(file);
            detected = true;
        } catch {
            continue;
        }

        for (const socket of parseProcNet(text, family)) {
            const entry = found.get(socket.port) || { port: socket.port, addresses: [] };
            if (!entry.addresses.includes(socket.address)) entry.addresses.push(socket.address);
            found.set(socket.port, entry);
        }
    }

    return { detected, ports: [...found.values()].sort((a, b) => a.port - b.port) };
}


module.exports = {
    LIMITS,
    createPortPolicy,
    listening,
    parseAllowlist,
    parseProcNet
};
