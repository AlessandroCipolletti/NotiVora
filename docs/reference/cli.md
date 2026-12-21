# CLI

`notivora --help` exits 0.

| Command | What it does |
|---------|----------------|
| `inspect --json` | Suggests the `inbox` preset and the generic host helpers. The JSON field `bridges` lists those helpers. Never suggests `all`. The host chooses another preset. |
| `init --preset <name> --dry-run` | Prints env lines and a host module. `--apply` writes files and refuses to overwrite unless `--force`. |
| `doctor --json` | Checks configuration. See [doctor](../agents/doctor.md). |
| `manifest --json` | Prints tested ids, presets, `providerLiveSuite`, and `providerLive`. |
| `features list --json` | Route, env, table, webhook, and secret catalog. This output wins over README prose. |
| `features enable <id> --plan` | Lists tables, routes, and env keys that would be added. Writes nothing. |
| `features enable <id> --apply` | Migrates the new tables and prints the new `NOTIVORA_FEATURES` line. Does not drop tables. |
| `features disable <id> --plan` | Reports live state and that disable does not drop tables. `--apply` is rejected. |
| `migrate` | Creates core tables plus tables for the selected features. |
| `migrate status` | Reports each feature baseline. |
| `dispatch` | Claims at most 100 due deliveries, sends that batch, and exits. Host cron runs it again for the rest. |
| `mcp` | Diagnostic tools only. Does not send. |

`--json` prints JSON. `--features` replaces `NOTIVORA_FEATURES` for that command.
