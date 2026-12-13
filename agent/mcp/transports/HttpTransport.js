const http = require("http");
const https = require("https");

const protocol = require("../protocol");


/*
|--------------------------------------------------------------------------
| Streamable HTTP Transport
|--------------------------------------------------------------------------
|
| One POST carries one message. The server may answer with a JSON body,
| or with an event stream when it wants to send progress notifications
| before the result. Both are handled here, because which one arrives is
| the server's choice and not something a call site should care about.
|
| A session id handed out by the server on initialize is echoed on every
| later request, which is what lets a stateful server keep the session.
|--------------------------------------------------------------------------
*/

const MAX_POST_RESPONSE_BYTES = 16 * 1024 * 1024;

const DEFAULT_PATHS = [
    "/mcp",
    "/"
];


function agentFor(url) {

    return url.protocol === "https:" ? https : http;
}


function normalizeEndpoint(rawUrl) {

    const url = new URL(rawUrl);

    /*
    | A base URL without a path is pointed at /mcp, the conventional
    | mount point, so a configuration only has to name the host.
    */

    if (url.pathname === "" || url.pathname === "/") {
        url.pathname = DEFAULT_PATHS[0];
    }

    return url;
}


function hasHeader(headers, targetLower) {

    return Object.keys(headers).some(key => key.toLowerCase() === targetLower);
}


function maskedHeaders(headers) {

    if (!headers || typeof headers !== "object") return undefined;

    const keys = Object.keys(headers);
    if (keys.length === 0) return undefined;

    return Object.fromEntries(keys.map(key => [key, "****"]));
}


class HttpTransport {

    static get kind() {

        return "http";
    }


    constructor(config = {}) {

        this.config = config;

        this.name = config.name || "http";

        this.endpoint =
            normalizeEndpoint(
                config.url ||
                (() => {
                    throw new Error(
                        `MCP server "${this.name}" has no url.`
                    );
                })()
            );

        this.sessionId = null;

        this.negotiatedVersion = null;

        this.connected = false;

        this.notificationHandler = () => {};

        this.requestHandler = null;

        this.diagnosticHandler = () => {};

        this.closeHandler = () => {};

        /*
        | P4-08: a server declared with oauth signs in once from the
        | console; its access token is attached here and refreshed when
        | it expires or a 401 says it no longer works.
        */
        this.auth =
            config.oauth
                ? require("../McpOAuth").providerFor(config)
                : null;
    }


    /*
    | P4-10: a server may send its own requests (elicitation, sampling)
    | inside a streamed answer; the result goes back in a new POST.
    */
    onRequest(handler) {

        this.requestHandler = handler || null;
    }


    onNotification(handler) {

        this.notificationHandler = handler || (() => {});
    }


    onDiagnostic(handler) {

        this.diagnosticHandler = handler || (() => {});
    }


    onClose(handler) {

        this.closeHandler = handler || (() => {});
    }


    diagnose(text) {

        this.diagnosticHandler(String(text));
    }


    isConnected() {

        return this.connected;
    }


    describe() {

        const headers = maskedHeaders(this.config.headers);

        return {
            kind: HttpTransport.kind,

            url: this.endpoint.toString(),

            connected: this.connected,

            session_id: this.sessionId,

            ...(headers ? { headers } : {})
        };
    }


    async connect() {

        this.connected = true;

        return this;
    }


    headers(extra = {}) {

        const configured = this.config.headers || {};
        const headers = {};

        if (!hasHeader(configured, "content-type") && !hasHeader(extra, "content-type")) {
            headers["content-type"] = "application/json";
        }
        if (!hasHeader(configured, "accept") && !hasHeader(extra, "accept")) {
            headers.accept = "application/json, text/event-stream";
        }

        Object.assign(headers, configured, extra);

        if (this.config.token && !hasHeader(headers, "authorization")) {
            headers.authorization = `Bearer ${this.config.token}`;
        }

        if (this.accessToken) {
            headers.authorization = `Bearer ${this.accessToken}`;
        }

        if (this.sessionId && !hasHeader(headers, "mcp-session-id")) {
            headers["mcp-session-id"] = this.sessionId;
        }

        if (this.negotiatedVersion && !hasHeader(headers, "mcp-protocol-version")) {
            headers["mcp-protocol-version"] = this.negotiatedVersion;
        }

        return headers;
    }


    /*
    | The transport is told the negotiated protocol version by the
    | client after initialize, because the header is required on every
    | later request by servers that implement the current revision.
    */

    setProtocolVersion(version) {

        this.negotiatedVersion = version;
    }


    async post(message, options = {}) {

        if (!this.auth) {
            return this.postOnce(message, options);
        }

        /* P4-08: a valid token first; one refresh and retry on a 401 */
        this.accessToken = await this.auth.accessToken();

        try {

            return await this.postOnce(message, options);

        } catch (error) {

            if (!error.unauthorized) {
                throw error;
            }

            this.accessToken = await this.auth.afterUnauthorized(error.wwwAuthenticate);

            return this.postOnce(message, options);
        }
    }


    postOnce(message, options = {}) {

        const timeoutMs =
            options.timeoutMs || 30000;

        const body =
            JSON.stringify(message);

        let deadline;
        const result = new Promise((resolve, reject) => {

            const request =
                agentFor(this.endpoint).request(
                    this.endpoint,
                    {
                        method: "POST",

                        headers: this.headers({
                            "content-length": Buffer.byteLength(body)
                        })
                    },
                    response => {

                        response.once("error", reject);
                        if (response.statusCode === 401) {

                            response.destroy();

                            const error =
                                new Error(
                                    `MCP server "${this.name}" answered 401: ${
                                        this.auth || this.config.oauth
                                            ? "the sign-in is missing or expired; sign in again from the console"
                                            : "it needs credentials (a token, or oauth: true to sign in from the console)"
                                    }`
                                );

                            error.unauthorized = true;
                            error.code = "MCP_UNAUTHORIZED";
                            error.wwwAuthenticate = response.headers["www-authenticate"] || null;

                            reject(error);

                            return;
                        }

                        if (response.statusCode < 200 || response.statusCode >= 300) {
                            response.destroy();
                            reject(new Error(`MCP server "${this.name}" answered HTTP ${response.statusCode}.`));
                            return;
                        }

                        const sessionId =
                            response.headers["mcp-session-id"];

                        if (sessionId) {
                            this.sessionId = sessionId;
                        }

                        const type =
                            String(response.headers["content-type"] || "");

                        if (type.includes("text/event-stream")) {

                            this.readEventStream(
                                response,
                                message,
                                resolve,
                                reject
                            );

                            return;
                        }

                        this.readJson(
                            response,
                            message,
                            resolve,
                            reject
                        );
                    }
                );

            deadline = setTimeout(() => {
                reject(new Error(`MCP request to "${this.name}" timed out after ${timeoutMs}ms.`));
                request.destroy();
            }, timeoutMs);
            deadline.unref?.();

            request.on("error", error => {

                reject(
                    new Error(
                        `MCP server "${this.name}" is unreachable: ${error.message}`
                    )
                );
            });

            request.write(body);

            request.end();
        });
        return result.finally(() => clearTimeout(deadline));
    }


    readJson(response, message, resolve, reject) {

        const chunks = [];

        this.readPostBody(response, chunk => chunks.push(chunk), reject);

        response.on("end", () => {

            const text =
                Buffer.concat(chunks).toString("utf8");

            /*
            | 202 with no body is the correct answer to a notification,
            | and there is nothing to parse.
            */

            if (text.trim() === "") {
                this.settle(null, message, resolve, reject);
                return;
            }

            let payload;

            try {

                payload = JSON.parse(text);

            } catch {

                reject(
                    new Error(
                        `MCP server "${this.name}" answered with a body that is not JSON: ${text.slice(0, 300)}`
                    )
                );

                return;
            }

            this.settle(payload, message, resolve, reject);
        });
    }


    /*
    | A streamed answer may carry notifications before the response that
    | belongs to this request. Notifications are forwarded, and the
    | first matching response ends the stream.
    */

    readEventStream(response, message, resolve, reject) {

        let settled = false;

        const decoder =
            new protocol.EventStreamDecoder(
                event => {

                    if (settled) {
                        return;
                    }

                    let payload;

                    try {

                        payload = JSON.parse(event.data);

                    } catch {

                        this.diagnose(
                            `event stream carried a non JSON payload: ${event.data.slice(0, 200)}`
                        );

                        return;
                    }

                    if (
                        protocol.isResponse(payload) &&
                        payload.id === message.id
                    ) {

                        settled = true;

                        response.destroy();

                        this.settle(payload, message, resolve, reject);

                        return;
                    }

                    if (protocol.isNotification(payload)) {
                        this.notificationHandler(payload);
                        return;
                    }

                    if (
                        payload &&
                        typeof payload.method === "string" &&
                        payload.id !== undefined &&
                        payload.id !== null
                    ) {
                        this.answerServerRequest(payload);
                    }
                },
                text => this.diagnose(text)
            );

        this.readPostBody(response, chunk => decoder.push(chunk), reject);

        response.on("end", () => {

            if (settled) {
                return;
            }

            /*
            | A stream that ends without answering is only correct for
            | a notification, which has no id to wait for.
            */

            if (!protocol.isRequest(message)) {

                resolve(undefined);

                return;
            }

            reject(
                new Error(
                    `MCP server "${this.name}" closed the stream without answering "${message.method}".`
                )
            );
        });
    }


    readPostBody(response, consume, reject) {

        let bytes = 0;
        response.on("data", chunk => {
            bytes += chunk.length;
            if (bytes > MAX_POST_RESPONSE_BYTES) {
                reject(new Error(`MCP response from "${this.name}" exceeded the byte limit.`));
                response.destroy();
                return;
            }
            consume(chunk);
        });
    }


    settle(payload, message, resolve, reject) {

        if (!protocol.isRequest(message)) {
            resolve(undefined);
            return;
        }

        const envelope = (Array.isArray(payload) ? payload : [payload]).find(
            item => protocol.isResponse(item) && item.id === message.id
        );

        if (!envelope) {
            reject(new Error(`MCP server "${this.name}" did not return the expected response.`));
            return;
        }

        if (envelope.error) {

            reject(
                protocol.toError(
                    envelope.error,
                    `${this.name}/${message.method}`
                )
            );

            return;
        }

        resolve(envelope.result);
    }


    answerServerRequest(message) {

        const handler =
            this.requestHandler ||
            (request => {
                if (request.method === "ping") return {};
                throw Object.assign(new Error(`method "${request.method}" is not supported by this client`), { code: -32601 });
            });

        Promise.resolve()
            .then(() => handler(message))
            .then(
                result => protocol.response(message.id, result),
                error => protocol.errorResponse(
                    message.id,
                    error && Number.isInteger(error.code) ? error.code : -32603,
                    (error && error.message) || "internal error"
                )
            )
            .then(answer => this.post(answer, { timeoutMs: 30000 }))
            .catch(error => this.diagnose(`could not answer "${message.method}": ${error.message}`));
    }


    async request(message, options = {}) {

        return this.post(message, options);
    }


    async send(message, options = {}) {

        await this.post(message, options);
    }


    async close() {

        /*
        | A stateful server keeps resources for a session, and the
        | specification says the client should say when it is done.
        */

        if (this.sessionId) {

            await new Promise(resolve => {

                const request =
                    agentFor(this.endpoint).request(
                        this.endpoint,
                        {
                            method: "DELETE",
                            headers: this.headers(),
                            timeout: 2000
                        },
                        response => {

                            response.resume();

                            response.on("end", resolve);
                        }
                    );

                request.on("error", () => resolve());

                request.on("timeout", () => {

                    request.destroy();

                    resolve();
                });

                request.end();
            }); /* courtesy close: the promise only ever resolves */
        }

        this.sessionId = null;

        this.connected = false;

        this.closeHandler({ code: 0, signal: null });
    }
}


module.exports = {
    HttpTransport,
    normalizeEndpoint
};
