"use strict";

/*
|--------------------------------------------------------------------------
| Preview: public tunnels (cloudflared, ngrok)
|--------------------------------------------------------------------------
|
| A tunnel never points at the app or at the console. Each tunnel gets its
| own small gateway on 127.0.0.1 (see gateway.js) that asks for the
| preview sign-in, keeps to PREVIEW_PORTS and only then forwards to the
| app; the provider's process publishes that gateway.
|
|   browser ─► https://xyz.trycloudflare.com ─► cloudflared ─► gateway ─► app
|
| The provider's binary must be installed and on PATH; the public address
| is read from its output. cloudflared's quick tunnels need no account;
| ngrok needs an authtoken (PREVIEW_NGROK_AUTHTOKEN, or ngrok's own
| config file).
|--------------------------------------------------------------------------
*/

const core = require("../../../agent");
const crypto = require("crypto");
const childProcess = require("child_process");
const { addAbortListener } = require("events");
const BestEffort = core.BestEffort;

const LIMITS = Object.freeze({ tunnels: 5, startMs: 30_000, outputLines: 20 });


const PROVIDERS = Object.freeze({

    cloudflared: {
        command: "cloudflared",
        args: gateway => ["tunnel", "--no-autoupdate", "--url", `http://127.0.0.1:${gateway}`],
        address: line => /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i.exec(line)?.[0] || null,
        failure: () => null,
        env: () => ({}),
        install: "https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/"
    },

    ngrok: {
        command: "ngrok",
        args: gateway => ["http", `127.0.0.1:${gateway}`, "--log", "stdout", "--log-format", "json"],
        address: line => {
            const entry = parseJson(line);
            return entry && typeof entry.url === "string" && /^https:\/\//.test(entry.url) ? entry.url : null;
        },
        failure: line => {
            const entry = parseJson(line);
            return entry && (entry.lvl === "eror" || entry.lvl === "crit") ? String(entry.err || entry.msg || "ngrok failed") : null;
        },
        env: settings => {
            const token = settings?.get?.("PREVIEW_NGROK_AUTHTOKEN");
            return token ? { NGROK_AUTHTOKEN: String(token) } : {};
        },
        install: "https://ngrok.com/download"
    }
});


function parseJson(line) {
    try {
        return JSON.parse(line);
    } catch {
        return null;
    }
}


/*
| startGateway(scope, port) → Promise<{ port, close() }>: the loopback
| gateway that guards the tunnel.
*/
function createTunnels({ settings, startGateway, logs = null, spawn = childProcess.spawn, now = () => Date.now() }) {

    const tunnels = new Map();

    function view(tunnel) {
        return {
            id: tunnel.id,
            port: tunnel.port,
            provider: tunnel.provider,
            status: tunnel.status,
            url: tunnel.url,
            error: tunnel.error,
            started_at: tunnel.startedAt,
            output: tunnel.output.slice(-LIMITS.outputLines)
        };
    }

    function record(level, message, details) {
        try {
            logs?.record?.(level, "preview", message, details);
        } catch {
            /* logging is best effort */
        }
    }

    function finish(tunnel, status, error = null) {

        if (tunnel.status === "stopped" || tunnel.status === "failed") return;

        clearTimeout(tunnel.timer);
        tunnel.status = status;
        tunnel.startup.abort(new Error(error || "tunnel startup cancelled"));
        tunnel.error = error;

        if (tunnel.child && tunnel.child.exitCode === null && !tunnel.child.killed) {
            /* already gone */
            BestEffort.kill(tunnel.child, "SIGTERM");
        }

        tunnel.gateway?.close();
        tunnel.gateway = null;

        record(status === "failed" ? "warn" : "info", `tunnel ${tunnel.provider} for port ${tunnel.port} ${status}`, { error });
    }

    function readLines(tunnel, stream) {

        let rest = "";

        stream?.setEncoding?.("utf8");
        stream?.on("data", chunk => {

            const lines = (rest + chunk).split(/\r?\n/);
            rest = lines.pop();

            for (const line of lines.filter(Boolean)) {

                tunnel.output.push(line.slice(0, 500));
                if (tunnel.output.length > LIMITS.outputLines * 2) tunnel.output.splice(0, LIMITS.outputLines);

                const definition = PROVIDERS[tunnel.provider];
                const address = tunnel.url ? null : definition.address(line);
                const failure = definition.failure(line);

                if (address && tunnel.status === "starting") {
                    clearTimeout(tunnel.timer);
                    tunnel.url = address.replace(/\/$/, "");
                    tunnel.status = "running";
                    record("info", `tunnel ${tunnel.provider} for port ${tunnel.port} at ${tunnel.url}`);
                } else if (failure && tunnel.status === "starting") {
                    finish(tunnel, "failed", failure);
                }
            }
        });
    }

    async function start(port, provider, { signal } = {}) {

        signal?.throwIfAborted();

        const definition = Object.hasOwn(PROVIDERS, provider) ? PROVIDERS[provider] : null;

        if (!definition) throw Object.assign(new Error(`provider must be one of: ${Object.keys(PROVIDERS).join(", ")}`), { status: 400 });

        const existing = [...tunnels.values()].find(tunnel => tunnel.port === port && tunnel.provider === provider && ["starting", "running"].includes(tunnel.status));

        if (existing) return view(existing);

        const live = [...tunnels.values()].filter(tunnel => ["starting", "running"].includes(tunnel.status));

        if (live.length >= LIMITS.tunnels) {
            throw Object.assign(new Error(`at most ${LIMITS.tunnels} tunnels at once; stop one first`), { status: 409 });
        }

        const id = crypto.randomBytes(6).toString("hex");
        const tunnel = { id, port, provider, status: "starting", url: null, error: null, startedAt: now(), output: [], child: null, gateway: null, timer: null, startup: new AbortController() };

        tunnels.set(id, tunnel);

        const disconnect = signal && addAbortListener(signal, () => stop(id));
        tunnel.timer = setTimeout(() => {
            if (tunnel.status === "starting") finish(tunnel, "failed", `${provider} gave no public address within ${LIMITS.startMs / 1000} s`);
        }, LIMITS.startMs);
        tunnel.timer.unref?.();

        try {
            const starting = tunnel.startup.signal;
            const gateway = await new Promise((resolve, reject) => {
                const cancelled = addAbortListener(starting, () => reject(starting.reason));
                Promise.resolve().then(() => {
                    starting.throwIfAborted();
                    return startGateway(`tun:${id}`, port, starting);
                }).then(gateway => {
                    if (starting.aborted) gateway.close();
                    else resolve(gateway);
                }).catch(reject).finally(() => cancelled[Symbol.dispose]());
            });
            if (starting.aborted) {
                gateway.close();
                return view(tunnel);
            }
            tunnel.gateway = gateway;
            tunnel.child = spawn(definition.command, definition.args(gateway.port), {
                stdio: ["ignore", "pipe", "pipe"],
                env: { ...process.env, ...definition.env(settings) },
                windowsHide: true
            });
        } catch (error) {
            finish(tunnel, "failed", error.message);
            return view(tunnel);
        } finally {
            disconnect?.[Symbol.dispose]();
        }

        tunnel.child.on("error", error => {
            finish(tunnel, "failed", error.code === "ENOENT"
                ? `${provider} is not installed or not on PATH; install it from ${definition.install}`
                : error.message);
        });

        tunnel.child.on("exit", (code, signal) => {
            if (tunnel.status === "starting" || tunnel.status === "running") {
                const last = tunnel.output[tunnel.output.length - 1] || "";
                finish(tunnel, "failed", `${provider} exited (${signal || code})${last ? `: ${last}` : ""}`);
            }
        });

        readLines(tunnel, tunnel.child.stdout);
        readLines(tunnel, tunnel.child.stderr);

        record("info", `starting tunnel ${provider} for port ${port}`);

        return view(tunnel);
    }

    /* stops a tunnel (or dismisses a failed one) */
    function stop(id) {

        const tunnel = tunnels.get(id);

        if (!tunnel) return false;

        finish(tunnel, "stopped");
        tunnels.delete(id);

        return true;
    }

    return {
        start,
        stop,
        get: id => (tunnels.has(id) ? view(tunnels.get(id)) : null),
        list: () => [...tunnels.values()].map(view),
        gatewayPorts: () => new Set([...tunnels.values()].map(tunnel => tunnel.gateway?.port).filter(Boolean)),
        closeAll: () => [...tunnels.keys()].forEach(stop)
    };
}


module.exports = { LIMITS, PROVIDERS, createTunnels };
