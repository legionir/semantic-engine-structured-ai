/*
 * Browser ESM entry point.
 *
 * auth-gate.js imports this file once the console is unlocked. There is no
 * build step: every import below is a relative URL the server serves as-is,
 * and the server preloads exactly this file's static import graph
 * (<link rel="modulepreload">, web/server/console/static-cache.js).
 *
 * The load is in two steps, so the page is drawn before the whole console
 * has arrived over the network:
 *
 *   1. the static imports: the store, the renderer and the conversation
 *      (chat-mount.js), which is drawn at once, with the sandbox banner
 *      and the health check it needs;
 *   2. the console controller (console.js), imported after that first
 *      paint; it mounts the other views and wires the page's controls.
 *      The views only a click opens load on that click (lazy.js).
 *
 * The module finishes evaluating (top-level await) once the console is
 * wired, so an import of it still means "the console has started".
 * test/web/console-load.test.js pins which modules stay out of step 1.
 */

import "./auth-transport.js";
import * as store from "./store.js";
import * as dom from "./dom.js";
import * as chat from "./chat.js";
import * as conversationModel from "./conversation-model.js";
import * as formatters from "./formatters.js";
import * as markdown from "./markdown.js";
import { mountChat } from "./chat-mount.js";
import { mountSandboxNotice } from "./sandbox-notice.js";
import { startHealth } from "./health-controller.js";

/* step 1: the conversation, and the sandbox banner above the composer as
   soon as /api/health answers (often the page's largest text) */
mountChat();
mountSandboxNotice();
startHealth();

/* step 2: the rest of the console (its controller mounts every other view) */
await import("./console.js");


/*
 * The store and the module graph for diagnostics and extensions: the
 * modules of the first paint as namespaces, the rest through load(name),
 * which imports one on demand (most are loaded already by then).
 */
const loaders = Object.freeze({
  runtimeState: () => import("./runtime-state.js"),
  executionModel: () => import("./execution-model.js"),
  discussionModel: () => import("./discussion-model.js"),
  approvalState: () => import("./approval-state.js"),
  execution: () => import("./execution-view.js"),
  events: () => import("./event-view.js"),
  plan: () => import("./plan-view.js"),
  discussion: () => import("./discussion-view.js"),
  composer: () => import("./composer-view.js"),
  settings: () => import("./settings-view.js"),
  mcp: () => import("./mcp-view.js"),
  history: () => import("./history-view.js"),
  projectView: () => import("./project-view.js"),
  logs: () => import("./logs-view.js"),
  terminal: () => import("./terminal-view.js"),
  files: () => import("./files-view.js"),
  skeletonView: () => import("./skeleton-view.js")
});

export const modules = Object.freeze({
  store,
  dom,
  chat,
  conversationModel,
  formatters,
  markdown,
  names: () => Object.keys(loaders),
  load: name => (loaders[name] ? loaders[name]() : Promise.reject(new Error(`unknown console module: ${name}`)))
});

if (typeof globalThis !== "undefined") {
  globalThis.StructuredAIApp = modules;
}
