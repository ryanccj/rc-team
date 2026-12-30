# rc-team

<div align="center">

![Version](https://img.shields.io/badge/version-0.1.0-3b82f6?style=flat-square)
![Node.js](https://img.shields.io/badge/node-%3E%3D22-339933?style=flat-square&logo=node.js&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178c6?style=flat-square&logo=typescript&logoColor=white)
![Roles](https://img.shields.io/badge/roles-5-6366f1?style=flat-square)
[![License: MIT](https://img.shields.io/badge/license-MIT-64748b?style=flat-square)](./LICENSE)

[English](./README.md) | [zh-TW](./README_zh.md)

</div>

**rc-team** is a lightweight virtual engineering team orchestrator and cross-project state manager for AI coding agents across **Antigravity**, **Claude Code**, **Codex**, and **Copilot CLI**. It pairs persistent **PM** and **TM** panes with ephemeral **Dev**, **DS**, and **QA** workers—keeping cross-project progress, external issue trackers, and approval gates cleanly separated from product repositories.

- **[herdr-core](https://github.com/herdrdev/herdr-core) — Terminal runtime & multi-node execution**: Keeps agent panes alive across disconnects, tracks real-time agent states (`idle`, `working`, `blocked`), and dispatches tasks to local or remote SSH/GPU nodes (`--on <host>`). Works with `herdr-app` (desktop) and [`hc-tui`](https://github.com/followcat/hc-tui) / `rct attach` (remote SSH servers).
- **[rc-flow](https://github.com/ryanccj/rc-flow) — Per-repository spec & delivery pipeline**: Serves as the underlying engineering protocol (`specs/`, `rc lint`, `/rc-explore` → `/rc-plan` → `/rc-gate` → `/rc-apply` → `/rc-review` → `/rc-pr` → `/rc-archive`, plus `/rc-research`) inside each managed repository.
- **Dual-layer cross-project state (`~/.team/`)**: Uses Node.js built-in `node:sqlite` (WAL mode + `ledger.jsonl` export) to separate PM delivery **`status`** (`backlog | todo | in_progress | blocked | done`) from TM engineering **`stage`** (`none | explore | plan | gate | research | apply | review | pr | archive`) and a dependency-aware task DAG—with zero external database daemons.

## Architecture & Workflow

```mermaid
flowchart TD
    Lead["Human Lead"] --> PM["PM Pane (~/.team, read-only on code)"]
    Lead --> TM["TM Pane (~/.team, thin orchestrator)"]

    PM <--> Tracker["Tracker Adapter (Linear / Jira / GitHub / GitLab)"]
    PM -->|"status: todo"| Ledger["~/.team/ledger.db (node:sqlite WAL + JSONL)"]
    TM <-->|"stage & task DAG"| Ledger
    TM -.->|"one-way milestone hints"| PM

    TM --> Gates["~/.team/gates.yaml (allow vs ask)"]
    TM --> Herdr["Herdr Driver (hc CLI + nodes.yaml)"]
    Herdr --> Dev["Dev Pane (local / dev node -> rc-flow)"]
    Herdr --> QA["QA Pane / Subagent (read-only -> rc-gate / rc-review)"]
    Herdr --> DS["DS Pane (CPU or remote GPU node -> rc-research)"]
    Dev --> Forge["Forge Adapter (GitHub gh / GitLab glab)"]
```

- **Two-layer state isolation**: PM owns business delivery `status` (aligned 1:1 with Jira/Linear boards); TM owns engineering `stage` and execution `tasks`. Updates project one-way (`todo` surfaces work for TM; `explore/plan` suggests `in_progress`; `archive` signals PM to verify acceptance criteria and close as `done`).
- **Context-clean TM**: TM never floods its persistent session reading large source trees or editing production code. It spawns fresh ephemeral workers per phase—matching `rc-flow`'s context isolation—and allocates a `git worktree` only when a second concurrent writing `dev` targets the same local repository.

## Quick Start

Requires **Node.js `>= 22.0.0`**, **[herdr-core](https://github.com/herdrdev/herdr-core)**, and at least one supported AI CLI (`claude`, `codex`, `copilot`, or `agy`).

> **Remote / SSH terminal UI**: `herdr` TUI is not compatible with `herdr-core`. On headless/SSH servers, install [`hc-tui`](https://github.com/followcat/hc-tui) directly (`curl -fsSL https://followcat.github.io/hc-tui/install.sh | sh`), or install `herdr-core` standalone (`curl -fsSL https://releases.herdr.dev/core/install.sh | sh`) and use `rc-team attach`.

```bash
# Install globally from npm (exposes `rc-team` and short alias `rct`)
npm install -g rc-team

# Initialize cross-project state directory (~/.team)
rc-team init

# Register allowed project repositories
rc-team project add ~/projects/my-app --tracker linear --forge github
rc-team project add ~/projects/api-svc --tracker jira --forge gitlab

# Optional: register a remote GPU / cluster node from ~/.ssh/config
rc-team node add gpu-01 --ssh jupyter-gpu-node --caps gpu,cuda --max-jobs 1

# Verify environment, projects, adapters, and SSH nodes
rc-team doctor

# Start persistent PM and TM panes via herdr-core (visible in herdr-app or hc-tui)
# In herdr-app, this opens labeled "PM" and "TM" tabs instantly (lazy bootstrap via ~/.team/AGENTS.md).
rc-team up
```

> **First-time launch note**: The very first time a CLI such as `claude` starts in `~/.team/`, it may pause in `blocked` state asking you to trust the folder once. Approve it once in that tab; on your first message, each pane reads `~/.team/AGENTS.md` + `roles/<role>.md` automatically.

Common pane lifecycle & layout operations:

```bash
rc-team up --layout split     # Switch live PM + TM into side-by-side panes (no restart)
rc-team up --layout tab       # Switch back to separate PM and TM tabs (no restart)
rc-team up tm                 # Reopen TM alone after closing it or typing /exit
rc-team up tm --restart       # Restart TM with a fresh session or newly selected CLI
rc-team attach pm             # Interactive attach on remote SSH servers (Ctrl+\ detaches)
rc-team down                  # Stop and remove PM/TM panes cleanly
rc-team clean --worktrees     # Remove finished zombie panes and stale .worktrees/
```

To safely upgrade built-in role templates after updating `rc-team` (without overwriting local config, custom edits, memory, or private adapters):

```bash
npm install -g rc-team@latest
rc-team update --dry-run
rc-team update
```

## Daily Workflow

### 1. Standard Feature Delivery (PM → TM → Dev / QA)

```text
You -> PM pane:
  Check Linear ENG-42 (or Jira PROJ-123), clarify acceptance criteria, and queue it for api-svc.
PM:
  Reads issue via Tracker Adapter, confirms scope & Non-Goals with you, records item in ledger.db:
  `rc-team item create -p api-svc -t "Batch inference queue" --ref PROJ-123 --status todo --ac "p95 < 200ms"`
  Notifies TM via idle-guarded `rc-team send tm "Ready: WI-001 (api-svc)"`.

TM:
  Updates `rc-team item stage WI-001 explore` (emits hint for PM -> `in_progress`).
  Creates DAG tasks and spawns fresh ephemeral workers in api-svc:
  1. `dev` (plan session): runs `/rc-explore` + `/rc-plan` -> writes `specs/changes/<id>/`
  2. `qa` (read-only session): runs `/rc-gate` -> outputs APPROVE / REVISE / BLOCK
  3. Checks `rc-team gate check` against `~/.team/gates.yaml`:
     - `allow`: spawns a fresh `dev` for `/rc-apply` + TDD + `rc lint`
     - `ask`: prints a 5-line decision brief and pauses for your sign-off
  4. `qa` (read-only session): runs `/rc-review` -> verifies diff & tests
  5. `dev`: runs `/rc-pr` via Forge Adapter (`gh` / `glab`) -> archives after merge
  Notifies PM when archived -> PM verifies AC and updates Linear/Jira (guarded by `gates.yaml`).
```

### 2. Remote Empirical Research (`ds` + `nodes.yaml`)

```text
TM:
  Creates a dependent task requiring GPU capability:
  `rc-team task create -i WI-001 -t "Tune batch size on GPU" -r ds -s research --caps gpu --after T-001`
  Once T-001 closes, T-002 automatically unblocks in `rc-team task ready`.
  TM checks `rc-team gate action gpu` (`allow` vs `ask`), then dispatches:
  `rc-team spawn -r ds -p api-svc -t T-002`
  -> Matches `gpu-01` in `nodes.yaml` and runs `hc run --bg --name ds-t-002 --on jupyter-gpu-node ...`
DS:
  Executes `/rc-research` with baseline + behavior guard, writes `specs/research/.../report.md`,
  closes T-002, and notifies TM to promote winning parameters through `dev` (`/rc-plan`).
```

<details>
<summary><strong>3. Switching AI CLIs Across Roles (`rc-team use`)</strong></summary>

`rc-team` resolves the AI harness in three layers (`--agent` flag > role override > global default):

```bash
rc-team use                                # Show global default and per-role harnesses
rc-team use copilot                        # Switch global default to Copilot CLI
rc-team use dev codex                      # Assign Codex to dev role only
rc-team use qa agy                         # Assign Antigravity to QA role only
rc-team use dev --clear                    # Revert dev back to global default
rc-team up --pm claude --tm agy            # One-off override when starting PM/TM
rc-team spawn -r dev -p my-app -t T-001 --agent copilot
```

Custom CLI binaries or extra flags can also be declared under `agents:` in `~/.team/config.yaml`.

</details>

<details>
<summary><strong>CLI Cheat Sheet</strong></summary>

| Command | Purpose |
| :--- | :--- |
| `rc-team init` | Initialize `~/.team/` configs, 5 role templates, and SQLite ledger |
| `rc-team update [--dry-run] [--force]` | Safely update unmodified built-in role templates |
| `rc-team use [role] [agent] [-m <model>] [--clear]` | View or switch active AI CLI globally or per role |
| `rc-team project add\|list\|remove` | Manage allowed project repositories in `~/.team/projects.yaml` |
| `rc-team node add\|list\|remove` | Manage local and remote SSH/GPU nodes in `~/.team/nodes.yaml` |
| `rc-team doctor [--skip-ssh] [--json]` | Check Node, `herdr-core`, AI CLIs, projects, adapters, and SSH reachability |
| `rc-team item create\|list\|show\|status\|stage` | Manage Work Items (PM `status` vs TM `stage`) |
| `rc-team task create\|ready\|claim\|close [--cleanup]` | Manage TM execution DAG tasks with atomic claims, unblocking, and optional pane/worktree cleanup |
| `rc-team tracker list\|import\|comment\|sync` | Fetch external issues into `ledger.db` or push gated updates back to Linear/GitHub/GitLab/Jira |
| `rc-team remember <fact> [--scope] [--kind]` | Store cross-session decisions, preferences, or lessons |
| `rc-team prime [-r <role>] [-p <project>]` | Output compact cross-session context briefing for a role pane |
| `rc-team gate check\|action [--json]` | Evaluate `~/.team/gates.yaml` (`allow` vs `ask`) |
| `rc-team up [pm\|tm] [--layout tab\|split\|headless] [--restart]` | Start, reopen, or rearrange persistent PM/TM panes via `herdr-core` (and `herdr-app`) |
| `rc-team down [pm\|tm] [--all]` | Stop and remove managed PM/TM panes (and optionally active worker panes) |
| `rc-team attach <pane>` | Attach interactively to a Herdr pane (`Ctrl+\` detaches) |
| `rc-team clean [--worktrees]` | Remove finished zombie Herdr panes and stale `.worktrees/` |
| `rc-team status [--json]` | Unified dashboard of items, tasks, `rc-flow` repos, and live `hc` panes |
| `rc-team spawn -r <role> -p <slug> [-t <id>] [--node] [--caps] [--agent]` | Spawn ephemeral worker pane with kickoff brief in `~/.team/inbox/` |
| `rc-team send <pane> <message> [--force]` | Idle-guarded message delivery to a Herdr pane |

</details>

## Roles Overview

| Role | Lifecycle | Focus & Guardrails | Template |
| :--- | :--- | :--- | :--- |
| **PM** | Persistent (`~/.team/`) | External intake (Linear/Jira/GitHub), business scope, Non-Goals, Given/When/Then AC, delivery `status`. Read-only on code. | [`pm.md`](./templates/roles/pm.md) |
| **TM** | Persistent (`~/.team/`) | Thin orchestrator: architecture trade-offs, blast radius, `stage` & task DAG, gate checks, multi-node dispatch. Never writes prod code directly. | [`tm.md`](./templates/roles/tm.md) |
| **QA** | Ephemeral (read-only) | Runs `/rc-gate` and `/rc-review`: traces AC & Spec IDs to L1/L2/L3 tests, hunts edge cases and slop. | [`qa.md`](./templates/roles/qa.md) |
| **Dev** | Ephemeral (repo / worktree) | Track A execution: `/rc-explore`, `/rc-plan`, fresh-context `/rc-apply` TDD, `/rc-debug`, `/rc-pr`. | [`dev.md`](./templates/roles/dev.md) |
| **DS** | Ephemeral (cluster node) | Track B Data Scientist / Empirical Researcher: `/rc-research`, model/algorithm R&D, system perf autoresearch, baselines & reproducible `report.md`. | [`ds.md`](./templates/roles/ds.md) |

## Cross-Harness & Adapter Compatibility

| Layer | Supported Built-Ins | Local / Custom Extension |
| :--- | :--- | :--- |
| **AI Harnesses** | `claude`, `codex`, `copilot`, `agy` | Custom command entries in `~/.team/config.yaml` (`agents:`) |
| **Tracker Adapters (PM)** | `linear` (GraphQL API), `github` (`gh`), `gitlab` (`glab`), `jira` (pluggable CLI bridge) | User-local adapters or custom CLI wrappers under `~/.team/adapters/` |
| **Forge Adapters (Dev/TM)** | `github` (`gh`), `gitlab` (`glab`) | Configured per project in `~/.team/projects.yaml` |
| **Terminal Runtime** | `herdr-app` (ADE) & `hc-tui` (third-party TUI) via `herdr-core` | Remote SSH nodes declared in `~/.team/nodes.yaml` |

## Optional: Herdr Sidebar Labels for Split Panes

When using `rc-team up --layout split`, **PM** and **TM** share one `PM | TM` tab, so Herdr's sidebar may show the tab name for both rows. Pass this prompt to your coding agent to customize it:

```text
Inspect my Herdr setup and customize the Agents sidebar so split panes display each pane's own name (`PM` / `TM`) instead of only the shared tab name. Keep existing settings intact and never overwrite built-in files in place.
```

## State & Directory Architecture

Runtime state lives strictly in **`~/.team/`** (overridable via `RC_TEAM_HOME`), keeping external tracker metadata and cross-project progress isolated from target Git repositories:

```text
~/.team/
├── AGENTS.md           # Role identity & lazy-bootstrap instructions for PM/TM (linked by CLAUDE.md & copilot-instructions.md)
├── config.yaml         # Global agent default (`claude`), layout (`tab|split|headless`), per-role overrides
├── projects.yaml       # Allowlisted project folders, tracker/forge mapping, autonomy level
├── nodes.yaml          # Local and remote SSH compute nodes with capability tags (`cpu`, `gpu`)
├── gates.yaml          # Engineering & external-write gate policies (`allow` vs `ask`)
├── roles/              # Installed role templates (`pm.md`, `tm.md`, `qa.md`, `dev.md`, `ds.md`)
├── adapters/           # User-local adapters or custom skills (never touched by `rc-team update`)
├── memory/             # Cross-project ADRs and durable team notes
├── inbox/              # External issue summaries and worker kickoff briefs (`task-<T-ID>.md`)
├── ledger.db           # Built-in node:sqlite (WAL) database: `items`, `tasks`, `memories`
└── ledger.jsonl        # Auto-exported JSONL snapshot for easy backup and inspection
```

- **Tiered Autonomy (`gates.yaml`)**: Engineering gates return `allow` only when QA verdict is `APPROVE`, `rc lint` passes, changed files stay within `max_files`, no sensitive paths (`migrations/**`, `k8s/**`, `**/auth/**`) are touched, and project autonomy is not `conservative`. External writes (`comment`, `merge`, `email`, `gpu`) default to `ask` until you explicitly relax them.
- **Concurrency Limits (`max_workers` & `max_jobs`)**: `max_workers` in `config.yaml` (default `3`) caps concurrent execution workers (`dev` + `ds`); read-only `qa` workers are exempt so `/rc-gate` and `/rc-review` can never be deadlocked or starved when execution slots are full. Individual nodes in `nodes.yaml` can also declare `max_jobs` (e.g. `max_jobs: 1` for a GPU node) to prevent overlapping jobs on shared hardware.

## References

`rc-team` builds on and synthesizes architectural patterns from these open-source projects:

| Repository | Key Inspiration |
| :--- | :--- |
| [bmad-code-org/BMAD-METHOD](https://github.com/bmad-code-org/BMAD-METHOD) | Distilled role mental models (PM, Architect/TM, QA/Test Architect, Developer) and structured artifact handoffs without heavy multi-persona ceremony |
| [gastownhall/beads](https://github.com/gastownhall/beads) *(orig. `steveyegge/beads`)* | Dependency-graph task ledger (`ready`, atomic `claim`, `close` unblocking), persistent `remember` memory, `prime` context injection, and JSONL interchange |
| [herdrdev/herdr-core](https://github.com/herdrdev/herdr-core) | Agent-native persistent terminal runtime with live `idle`/`working`/`blocked` status detection and remote `--on <machine>` SSH execution |
| [followcat/hc-tui](https://github.com/followcat/hc-tui) | Community terminal UI for `herdr-core` providing a live sidebar, tabs, and split panes over SSH |
| [ryanccj/rc-flow](https://github.com/ryanccj/rc-flow) | Per-repository spec-driven pipeline (`specs/`, `rc lint`, Track A delivery + Track B `rc-research`), context isolation, and safe manifest-tracked updates |

## Development

```bash
npm install
npm run typecheck && npm run lint && npm test && npm run build
```
