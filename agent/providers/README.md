# Provider abstraction (roadmap P1-1)

One interface, `LLMProvider`, with an adapter per API. Every adapter takes the
OpenAI-style chat request the runtime already builds and answers in the
`chat.completion` shape, so `ActionParser`, `NativeToolCallAdapter` and
`ResponseRepair` work unchanged for all of them.

| `AGENT_PROVIDER`    | API                               | auth                         | stream          | tools | vision | prompt caching            | token count |
|---------------------|-----------------------------------|------------------------------|-----------------|-------|--------|---------------------------|-------------|
| `openai-compatible` | `{AGENT_BASE_URL}/chat/completions` (default, the behaviour before P1-1) | Bearer | SSE | yes | yes | server-dependent | estimate |
| `openai`            | Chat Completions                  | Bearer                       | SSE             | yes   | yes    | automatic                 | estimate    |
| `openai-responses`  | Responses (`/responses`, `store:false`) | Bearer                 | SSE             | yes   | yes    | automatic                 | estimate    |
| `anthropic`         | Messages (`/v1/messages`)         | `x-api-key`                  | SSE             | yes   | yes    | `cache_control` on system + tools | native |
| `gemini`            | `generateContent` (v1beta)        | `x-goog-api-key`             | SSE (`alt=sse`) | yes   | yes    | implicit                  | native      |
| `azure-openai`      | deployments chat completions, or `/openai/v1` | `api-key`        | SSE             | yes   | yes    | automatic                 | estimate    |
| `bedrock`           | Converse / ConverseStream         | Bedrock API key (Bearer) or IAM SigV4 | AWS event stream | yes | base64 images | `cachePoint` (Anthropic/Nova) | estimate |
| `ollama`            | native `/api/chat`                | none (Bearer if set)         | NDJSON          | yes   | yes    | none                      | estimate    |
| `openrouter`        | OpenAI-compatible gateway         | Bearer                       | SSE             | yes   | yes    | model-dependent           | estimate    |

## Settings

All values come from the settings store (environment, CLI flags, console), never
from a project file: `AGENT_PROVIDER`, `AGENT_PROVIDER_REGION` and the secret
settings below are locked by `WorkspaceTrust`.

- `AGENT_PROVIDER`, `AGENT_BASE_URL`, `AGENT_API_KEY`, `AGENT_TEMPERATURE`
  - for any provider other than `openai-compatible`, `AGENT_BASE_URL` is used only when
    it was set; otherwise the vendor endpoint applies.
- `AGENT_PROVIDER_REGION` (Bedrock), `AZURE_OPENAI_API_VERSION`
- `BEDROCK_ACCESS_KEY_ID`, `BEDROCK_SECRET_ACCESS_KEY`, `BEDROCK_SESSION_TOKEN` (secret; only
  needed without a Bedrock API key)
- `PROMPT_CACHING` (default on)
- `PROVIDER_ROLES` (secret, JSON): a model per role, e.g.

  ```json
  {
    "planner":  "anthropic:claude-opus-4-1",
    "coder":    { "provider": "openai", "model": "gpt-4.1", "apiKey": "..." },
    "observer": { "provider": "ollama", "model": "qwen2.5-coder:7b",
                  "fallbacks": ["openrouter:qwen/qwen-2.5-coder-32b-instruct"] }
  }
  ```

- `PROVIDER_FALLBACKS` (secret, JSON list): tried in order when the primary still fails.
- `PROVIDERS` (JSON list): named endpoints a layer may point at. Each entry is
  `{id, type, baseUrl, apiKey, region?, apiVersion?, maxTokens?, idleTimeoutMs?, streamUsage?}`: a unique `id` of
  `[a-z0-9_-]` (no `/`; `default` is reserved), a `type` from the registry
  table above, an `http(s)` `baseUrl`, and an `apiKey` that is only ever a
  `${secret:NAME}` reference — the value lives in the SecretStore, no route
  returns it, and logs mask it. A project file that sets `PROVIDERS` (or any
  `ENDPOINT_*` key) is refused by `WorkspaceTrust`. Two providers:

  ```json
  [
    { "id": "p-anthropic", "type": "anthropic",
      "baseUrl": "https://api.anthropic.com", "apiKey": "${secret:ANTHROPIC_KEY}" },
    { "id": "p-openrouter", "type": "openrouter",
      "baseUrl": "https://openrouter.ai/api/v1", "apiKey": "${secret:OPENROUTER_KEY}" }
  ]
  ```

  Per-endpoint tuning (all optional):
  - `maxTokens` — this endpoint's output ceiling. A request never asks for
    more, even when `MAX_RESPONSE_TOKENS` is higher, and a request without
    a limit of its own carries it (a model with a small output window).
  - `idleTimeoutMs` — replaces `MODEL_IDLE_TIMEOUT_MS` for attempts that go
    to this endpoint (a slow reasoning gateway).
  - `streamUsage` — `on`, `off` or `auto` (the default). `on` sends
    `stream_options.include_usage` on every streamed request so the usage
    view gets real token counts; `auto` sends it only to hosts known to
    accept it (OpenAI, OpenRouter, DeepSeek, Together, Groq, Fireworks,
    Mistral, xAI, Gemini's OpenAI endpoint); an endpoint that refuses it is
    learned and the field dropped.

  ```json
  { "id": "hyper", "type": "openai-compatible", "baseUrl": "https://gateway.example/v1",
    "apiKey": "${secret:HYPER_KEY}", "maxTokens": 8192, "idleTimeoutMs": 240000,
    "streamUsage": "on" }
  ```

- `ENDPOINT_<ROLE>_MODEL` for a role (`MAIN`, `L1`, `L2`, `L3`, `SUMMARY`) may
  be a `Provider/Model` reference into `PROVIDERS`, split on the **first** `/`:
  `p3/qwen/qwen-2.5` is provider `p3` with model `qwen/qwen-2.5`, and a model
  without a prefix resolves against `default` (the primary endpoint). With
  `PROVIDERS` configured an unknown id is a clear error; without any `PROVIDERS`
  a slash stays part of the model name. The legacy `provider:model` short form
  keeps working in `PROVIDER_ROLES` and `PROVIDER_FALLBACKS`.
- `ENDPOINT_<ROLE>_FALLBACKS` (secret, JSON list): the layer's own fallback
  chain — provider specs or `Provider/Model` refs tried in order when that
  layer's request fails with 429 or a 5xx. The router records
  `routing.fallback` and never retries an abort or a stream that already
  emitted output. Empty uses `PROVIDER_FALLBACKS`.
- `AGENT_PROXY_URL` (secret, optional): routes every provider request through `http://host:port`, `socks5://host:port` or `socks5h://host:port`. Credentials may be included in the URL and are masked in the web settings view. It is read for each request; changing it in the console takes effect on the next request without restarting the provider router. `--proxy-url <url>` sets it for a CLI process, or set `AGENT_PROXY_URL` in the environment.
- `MAX_REQUEST_RETRIES`, `RETRY_BASE_MS`, `MAX_REQUEST_MS`: retry and timeout policy.

An entry for a provider other than the primary one never inherits the primary
endpoint or key, and it must name its own model. When a layer names a
`PROVIDERS` entry, that layer wins over the same role in `PROVIDER_ROLES`
(once-per-role warning in the log).

## Router

`createRouter().complete(request, { role, signal, onDelta })` retries 429, 5xx,
network errors and timeouts with exponential backoff and jitter (or exactly the
server's `Retry-After`), then moves to the next fallback. Cancelled requests and
streams that already produced output are not retried. The answer carries
`routing: { provider, model, role, attempts, fallback }`.

`chatCompletions(body, options)` accepts the body `RequestBuilder` produces, so
the agent loop can switch to the router without changing its request code.

## Tests

`test/p1/p11.test.js` runs every adapter against recorded answers in
`test/fixtures/providers.json` (chat, stream, tool call, 429, 5xx, prose-wrapped
actions). `test/providers/provider-catalog.test.js` covers the phase-2 catalog:
`PROVIDERS` validation, `Provider/Model` ref parsing, multi-provider layer
routing and cross-provider fallback, all against the same recorded answers and
without the network. `ci/provider-smoke.js` runs one fixed scenario against real providers
whose credentials are present. `.github/workflows/provider-smoke.yml` runs it
nightly and requires at least four configured providers. Add the corresponding
GitHub Actions secrets (`SMOKE_OPENAI_API_KEY`/`MODEL`,
`SMOKE_ANTHROPIC_API_KEY`/`MODEL`, `SMOKE_GEMINI_API_KEY`/`MODEL`, and
`SMOKE_OPENROUTER_API_KEY`/`MODEL`; Azure is optional) before expecting that
workflow to pass.
