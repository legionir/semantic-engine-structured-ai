# Slash commands: CLI and web console

The same command has the same name on both surfaces, and each accepts the other's name as an alias. A row with one side says where the other surface does it instead.

This table is generated from `agent/interactive/CommandTable.js`; `test/contracts/commands.contract.test.js` fails when they drift apart.

<!-- commands:start -->
| CLI | Web console | Note |
| --- | --- | --- |
| `/help`, `/commands` | `/help`, `/commands` |  |
| `/clear`, `/new` | `/clear`, `/new` |  |
| `/history` | `/history` |  |
| `/approve` | `/mode` | the web's mode also takes plan |
| `/model` | `/llm` | the web opens the provider and model settings |
| `/init` | `/init` |  |
| `/skill` | `/skill` | the web also opens the Skills panel with /skills |
| `/exit`, `/quit` | — | web: close the tab |
| `/workspace` | — | web: shown in the header |
| `/limits` | — | web: /settings |
| `/stats` | — | web: /system |
| `/tools` | — | web: /settings (tool groups) |
| `/agents` | — | web: /settings (agents) |
| `/policy` | — | web: /settings (policy) |
| `/save` | — | web: Copy under the answer |
| — | `/stop`, `/cancel` | CLI: Ctrl-C |
| — | `/palette` | CLI: /help |
| — | `/execution` | CLI: printed while the task runs |
| — | `/events` | CLI: printed while the task runs (AGENT_VERBOSE) |
| — | `/plan` | CLI: the plan tools' output |
| — | `/settings` | CLI: environment variables or .env |
| — | `/mcp` | CLI: agent mcp |
| — | `/logs` | CLI: the log files under the data directory |
| — | `/usage`, `/tokens` | CLI: the usage/*.jsonl files under the data directory |
| — | `/system` | CLI: /stats |
| — | `/terminal`, `/term`, `/sh` | CLI: it is the terminal |
| — | `/files` | CLI: the shell |
| — | `/processes`, `/ps` | CLI: the shell |
| — | `/preview`, `/open`, `/tunnel` | CLI: the app's own address |
| — | `/discussion` | CLI: agent discuss |
| — | `/changes` | CLI: git diff |
| — | `/review` | CLI: agent review |
| — | `/projects` | CLI: agent projects |
| — | `/new-project` | CLI: agent projects add |
| — | `/effort` | CLI: --effort |
| — | `/raw`, `/markdown` | CLI: always raw text |
| — | `/templates`, `/tpl`, `/template` | CLI: paste the template |
<!-- commands:end -->
