# BC batch 10 report (no fa/RTL) — 2026-12-09
Branch: vibe/bc-acceptance-bc. RT-11 evidence batch (no code changes).

## RT-11 sandbox + terminal readiness — implemented + tested
- Server: agent/tools/process/SandboxDoctor.js diagnose() wired into
  startup and pre-run checks (agent/cli/Cli.js, ServerDoctor,
  DoctorEnvironment); CLI doctor reports mode/status/warnings.
  Unit coverage: test/p1/p12.test.js, test/install/install.test.js.
- UI: web/public/app/sandbox-notice.js — banner above composer
  (red in test mode, amber when no sandbox), "Sandbox settings" action
  opening Settings, dismiss; red header chip in test mode; System modal
  Server card carries the sandbox badge + degraded reason (M5-6/U3).
- Regression: test/ui/scenarios/sandbox-notice.js (banner tones, chip,
  System card) runs inside test/ui/ui.test.js.
- Full ui group re-run this batch: 21/21 passed in 118.6s on win32
  (incl. gallery 4/4, no-native-dialogs 1/1, timezone, tokens, backoff).

## Still blocked / open (unchanged)
- §7 replays: no provider keys. S2-2 reorder: mockup gate. Q7-7: device.
- Q7-5: lighthouse env-blocked.
- Open next: B7/F0-4 clip audit, B8 overflow audit, M5/G6 per-screen
  evidence, §2/§10 hygiene.
