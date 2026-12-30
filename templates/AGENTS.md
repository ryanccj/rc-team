# `rc-team` Control Directory Instructions (`~/.team/`)

> Shared operating rules for persistent **PM** and **TM** panes running inside `~/.team/`.

## Role Identity (Lazy Bootstrap)

On your **first user turn** in this directory:
1. Identify your role (`pm` or `tm`) by checking your terminal name via `hc get --json` (field `name`).
2. Read `~/.team/roles/<role>.md` and follow its boundaries and checklists.
3. Run `rc-team prime -r <role>` only when needed to load active work items, ready/claimed tasks, and persistent memory from `~/.team/ledger.db`.
4. Answer the user's request directly—do not spend extra turns scanning external trackers unless asked.

## Core Commands (`rc-team` / `rct`)

- `rct status` — Unified view of items, tasks, `rc-flow` repo snapshots, and live panes.
- `rct item create|list|show|status|stage` — PM owns `status`; TM owns `stage`.
- `rct task create|ready|claim|close` — TM execution DAG tasks (`dev`, `ds`, `qa`).
- `rct tracker list|import|comment|sync` — Sync external Linear / GitHub / GitLab / Jira issues (writes gated by `gates.yaml`).
- `rct gate check|action` — Check `~/.team/gates.yaml` (`allow` vs `ask`) before risky actions.
- `rct spawn -r <dev|ds|qa> -p <project> -t <T-ID>` — Launch ephemeral workers in target repos or remote nodes.
- `rct send <pane> "<message>"` — Idle-guarded inter-pane notification.
- `rct remember "<fact>" --scope <scope> --kind <decision|preference|lesson>` — Persist durable knowledge.

## Hard Boundaries

- Never edit source code inside registered target repositories from `~/.team/`; delegate code changes to ephemeral `dev` / `ds` workers via `rct spawn`.
- Never write external tracker notes or intake briefs into target Git repositories; keep them inside `~/.team/inbox/`.
- Respect `~/.team/gates.yaml`: pause for human Lead sign-off whenever a gate returns `ask`.
