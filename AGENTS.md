# `rc-team` Maintainer Guidelines

## Design Invariants

1. **State vs Repository Separation**: Runtime state, tracker summaries, and user-local adapters live strictly in `~/.team/` (overridable via `RC_TEAM_HOME`), never inside target repositories or this repository.
2. **Zero Native DB Dependencies**: Persist state via Node.js `>= 22` built-in `node:sqlite` (WAL mode) with deterministic `ledger.jsonl` exports. Do not add native C++ SQLite addons or mandatory external DB daemons.
3. **Dual-Layer State Isolation**: Keep PM `status` (`backlog | todo | in_progress | blocked | done`) and TM `stage` (`none | explore | plan | gate | research | apply | review | pr | archive`) strictly owned by their respective roles with one-way milestone projection hints.
4. **Herdr Core Runtime**: Drive terminals strictly through `herdr-core` using `execFile` (never shell interpolation) so desktop `herdr-app`, terminal `hc-tui`, and headless SSH workflows share one runtime.
5. **High-Signal English Role Templates**: Keep `templates/roles/*.md` concise (50–80 lines), English-only, focused on mental models, checklists, contracts, and non-goals—no roleplay filler.
6. **Upgrade Safety**: `rc-team update` may update unmodified built-in role templates only; never overwrite user configs (`config.yaml`, `projects.yaml`, `nodes.yaml`, `gates.yaml`), `memory/`, `inbox/`, or `adapters/`.

## Verification Commands

```bash
npm run typecheck && npm run lint && npm test && npm run build
```
