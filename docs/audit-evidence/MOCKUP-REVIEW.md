# Mockup review package (batch 21) — user decision needed

The tracker's UI closure rule requires an approved mockup per screen.
Four mockups were pre-approved (Home, Chat, Projects, Conversation
Sheet). Everything below is `EN-only` per the 2026-12-09 directive.

## 1. As-built review set (approve as mockups?)
62 shots in `docs/audit-evidence/screenshots/after/` (light/dark ×
360/390/412/768/1440, 0 hOverflow, 26 clipped all titled):

| Screen | Shots |
|---|---|
| home-dashboard | light/dark-360/390/412/768/1440-home-dashboard.png |
| home-chat | light/dark-…-home-chat.png |
| home-projects | light/dark-…-home-projects.png |
| console-chat | light/dark-…-console-chat.png (+ console-wide) |
| console-terminal | light/dark-…-console-terminal.png |
| console-files | light/dark-…-console-files.png |
| console-more | light/dark-…-console-more.png |

If these 8 are approved as-built, F1 + S2-1/3 + W4-1/2 + M5-2/3 close
their "matches mockup" clauses immediately (implementation + tests +
axe already green).

## 2. Decisions that need explicit approval (code gated on these)
- **S2-2 nav order.** Spec: Chat · Files · Terminal · Run · More.
  Current: Terminal · Files · Chat · Projects · More (see
  `mobile-tabs.js:7`). Reorder patch is NOT applied until approved.
- **11.5px tiny text (61 hits)** and **496 smallTargets <44px**:
  full lists in `screenshots/after/_audit.json`. Bumping them changes
  the visual design — needs per-screen approval, not a blind codemod.
- **Q7-8 rollout**: flip `ui-next` default on + delete legacy
  `styles/home.css` + `styles/theme-light.css` (both still referenced
  by `home.html`/`index.html`). One release after approval.

## 3. Surfaces with no as-built shot yet (designed mockups needed)
Settings hub + LLM/model rows + MCP form + Skills + Agents panel
(detail/override/project forms) + Appearance, Events modal states,
Run outcome card (stopped/failed/budget/deadline), Composer states
(sending/running/stopping + offline), Approval request sheet,
Discussion (personas, transcript), Schedules + New-job form,
Templates, Logs modal (filters, Clear/Undo), System/Sandbox/Sensors,
Notifications onboarding, Login/offline/error, Project sheet,
Conversation sheet states (pinned/search/delete), Home empty states
(no model, no work). Propose light/dark PNGs per surface before
implementation, per the plan's mockup gate.

## 4. Blocked items this package does NOT unblock
- §7 provider replays (no provider keys on this server).
- Q7-7 real-device checklist (needs a physical Android device).
- Q7-5 formal Lighthouse ≥90/INP/LCP (CLI stalls on the streaming
  app pages on this host; see BC-BATCH15-REPORT §2).
