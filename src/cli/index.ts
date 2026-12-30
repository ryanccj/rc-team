import chalk from 'chalk';
import { Command } from 'commander';
import { runDoctor } from '../commands/doctor.js';
import { runEngineeringGateCheck, runExternalGateCheck } from '../commands/gate.js';
import { runInit } from '../commands/init.js';
import { addNode, listNodes, removeNode } from '../commands/node.js';
import { addProject, listProjects, removeProject } from '../commands/project.js';
import {
  cleanupClosedTaskResources,
  runAttach,
  runClean,
  runDown,
  runSend,
  runSpawn,
  runStatus,
  runUp,
  type PersistentRole
} from '../commands/runtime.js';
import {
  runTrackerComment,
  runTrackerImport,
  runTrackerList,
  runTrackerSync
} from '../commands/tracker.js';
import { runUpdate } from '../commands/update.js';
import { runUse } from '../commands/use.js';
import {
  EXTERNAL_ACTIONS,
  ITEM_STAGES,
  ITEM_STATUSES,
  LAYOUT_MODES,
  PRIORITIES,
  ROLES,
  TASK_STAGES,
  WORKER_ROLES,
  type AutonomyLevel,
  type ExternalAction,
  type ForgeKind,
  type ItemStage,
  type ItemStatus,
  type LayoutMode,
  type Priority,
  type RoleName,
  type TaskStage,
  type TrackerKind,
  type WorkerRole
} from '../core/config-schema.js';
import type { GateVerdict } from '../core/gate-engine.js';
import { TeamLedger } from '../core/ledger.js';
import { getTeamPaths } from '../core/paths.js';

function withLedger<T>(fn: (ledger: TeamLedger) => T): T {
  const paths = getTeamPaths();
  const ledger = new TeamLedger(paths.ledgerDb, paths.ledgerJsonl);
  try {
    return fn(ledger);
  } finally {
    ledger.close();
  }
}

function splitCsv(raw?: string): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export function buildProgram(): Command {
  const program = new Command();

  program
    .name('rc-team')
    .description(
      'Virtual engineering team orchestration and cross-project state manager for rc-flow and Herdr'
    )
    .version('0.1.0');

  program
    .command('init')
    .description('Initialize state directory (~/.team) with configs, roles, and SQLite ledger')
    .action(async () => {
      const res = await runInit();
      console.log(chalk.green(`Initialized rc-team state at ${res.home}`));
      for (const file of res.created) {
        console.log(`  ${chalk.cyan('+')} ${file}`);
      }
      if (res.skipped.length > 0) {
        console.log(chalk.dim(`Skipped ${res.skipped.length} existing files.`));
      }
    });

  program
    .command('update')
    .description('Safely update built-in role templates without overwriting local edits')
    .option('--dry-run', 'Preview changes without writing files')
    .option('--force', 'Overwrite locally modified built-in role templates')
    .action(async (opts: { dryRun?: boolean; force?: boolean }) => {
      const res = await runUpdate(opts);
      console.log(
        `Updated: ${res.updated.length}, Protected: ${res.protected.length}, Unchanged: ${res.unchanged.length}`
      );
      for (const f of res.updated) console.log(`  ${chalk.green('~')} roles/${f}`);
      for (const f of res.protected)
        console.log(`  ${chalk.yellow('!')} roles/${f} (local edits preserved)`);
    });

  program
    .command('use')
    .description('View or switch active AI CLI harness globally or per role')
    .argument('[target]', 'Agent name (claude|codex|copilot|agy) or role (pm|tm|qa|dev|ds)')
    .argument('[agent]', 'Agent name when target is a role')
    .option('-m, --model <model>', 'Optional model override')
    .option('--clear', 'Remove a role-specific override')
    .option('--json', 'Output JSON')
    .action(
      async (
        target: string | undefined,
        agent: string | undefined,
        opts: { model?: string; clear?: boolean; json?: boolean }
      ) => {
        const summary = await runUse({
          target,
          agent,
          model: opts.model,
          clear: opts.clear
        });
        if (opts.json) {
          console.log(JSON.stringify(summary, null, 2));
          return;
        }
        console.log(
          `${chalk.bold('Global')}: ${chalk.cyan(summary.globalAgent)}${summary.globalModel ? ` (${summary.globalModel})` : ''}`
        );
        for (const role of ROLES) {
          const info = summary.roles[role];
          const tag = info.source === 'role' ? chalk.yellow('[role]') : chalk.dim('[global]');
          console.log(
            `  ${role.padEnd(5)} ${info.agent.padEnd(8)} ${tag}${info.model ? ` model=${info.model}` : ''}`
          );
        }
      }
    );

  // --- project ---
  const projectCmd = program
    .command('project')
    .description('Manage registered project folders in ~/.team/projects.yaml');

  projectCmd
    .command('add')
    .argument('<path>', 'Path to target project repository')
    .option('-n, --name <slug>', 'Project slug override')
    .option('--tracker <kind>', 'Tracker adapter (linear|jira|github|gitlab|none)', 'github')
    .option('--tracker-ref <ref>', 'External team key or repo reference')
    .option('--forge <kind>', 'Forge adapter (github|gitlab|none)', 'github')
    .option('--autonomy <level>', 'conservative|balanced|autonomous', 'balanced')
    .option('--skills <csv>', 'Comma-separated custom skill names')
    .action(
      async (
        projectPath: string,
        opts: {
          name?: string;
          tracker: TrackerKind;
          trackerRef?: string;
          forge: ForgeKind;
          autonomy: AutonomyLevel;
          skills?: string;
        }
      ) => {
        const res = await addProject({
          projectPath,
          name: opts.name,
          tracker: opts.tracker,
          trackerRef: opts.trackerRef,
          forge: opts.forge,
          autonomy: opts.autonomy,
          skills: splitCsv(opts.skills)
        });
        console.log(
          chalk.green(`Registered project "${res.slug}" -> ${res.entry.path}`)
        );
      }
    );

  projectCmd
    .command('list')
    .option('--json', 'Output JSON')
    .action(async (opts: { json?: boolean }) => {
      const projects = await listProjects();
      if (opts.json) {
        console.log(JSON.stringify(projects, null, 2));
        return;
      }
      const entries = Object.entries(projects);
      if (entries.length === 0) {
        console.log(chalk.dim('No projects registered. Run "rc-team project add <path>".'));
        return;
      }
      for (const [slug, p] of entries) {
        console.log(
          `${chalk.cyan(slug.padEnd(16))} ${p.tracker}/${p.forge}  ${p.autonomy.padEnd(12)} ${p.path}`
        );
      }
    });

  projectCmd
    .command('remove')
    .argument('<name>', 'Project slug')
    .action(async (name: string) => {
      const removed = await removeProject({ name });
      console.log(
        removed
          ? chalk.green(`Removed project "${name}".`)
          : chalk.yellow(`Project "${name}" not found.`)
      );
    });

  // --- node ---
  const nodeCmd = program
    .command('node')
    .description('Manage local & remote SSH compute nodes in ~/.team/nodes.yaml');

  nodeCmd
    .command('add')
    .argument('<name>', 'Node name (e.g. gpu-01)')
    .option('--ssh <host>', 'SSH host alias from ~/.ssh/config')
    .option('--caps <csv>', 'Capabilities (e.g. gpu,cuda)', 'cpu,git')
    .option('--herdr <bin>', 'Herdr CLI binary name on node', 'hc')
    .option('--workdir <dir>', 'Base working directory on remote node')
    .option('--max-jobs <n>', 'Optional per-node concurrent job limit (e.g. 1 for GPU)')
    .action(
      async (
        name: string,
        opts: {
          ssh?: string;
          caps?: string;
          herdr?: string;
          workdir?: string;
          maxJobs?: string;
        }
      ) => {
        const parsedMaxJobs =
          opts.maxJobs !== undefined ? Number.parseInt(opts.maxJobs, 10) : undefined;
        const res = await addNode({
          name,
          ssh: opts.ssh,
          caps: splitCsv(opts.caps),
          herdr: opts.herdr,
          workdir: opts.workdir,
          maxJobs: parsedMaxJobs
        });
        console.log(
          chalk.green(
            `Registered node "${res.name}" (${res.entry.transport}, caps=[${res.entry.caps.join(',')}]${res.entry.max_jobs ? `, max_jobs=${res.entry.max_jobs}` : ''})`
          )
        );
      }
    );

  nodeCmd
    .command('list')
    .option('--json', 'Output JSON')
    .action(async (opts: { json?: boolean }) => {
      const nodes = await listNodes();
      if (opts.json) {
        console.log(JSON.stringify(nodes, null, 2));
        return;
      }
      for (const [name, n] of Object.entries(nodes)) {
        const limit = n.max_jobs !== undefined ? ` max_jobs=${n.max_jobs}` : '';
        console.log(
          `${chalk.cyan(name.padEnd(14))} ${n.transport.padEnd(6)} ${String(n.host ?? '-').padEnd(18)} caps=[${n.caps.join(',')}]${limit}`
        );
      }
    });

  nodeCmd
    .command('remove')
    .argument('<name>', 'Node name')
    .action(async (name: string) => {
      const removed = await removeNode({ name });
      console.log(
        removed
          ? chalk.green(`Removed node "${name}".`)
          : chalk.yellow(`Node "${name}" not found.`)
      );
    });

  // --- doctor ---
  program
    .command('doctor')
    .description('Verify Node, herdr-core, AI CLIs, registered projects, and SSH nodes')
    .option('--skip-ssh', 'Skip SSH connectivity probes')
    .option('--json', 'Output JSON')
    .action(async (opts: { skipSsh?: boolean; json?: boolean }) => {
      const report = await runDoctor({ skipSsh: opts.skipSsh });
      if (!report.ok) {
        process.exitCode = 1;
      }
      if (opts.json) {
        console.log(JSON.stringify(report, null, 2));
        return;
      }
      for (const c of report.checks) {
        const icon = c.ok ? chalk.green('✓') : chalk.yellow('!');
        console.log(`${icon} ${c.name.padEnd(18)} ${c.detail}`);
      }
    });

  // --- item ---
  const itemCmd = program
    .command('item')
    .description('Manage Work Items with separate PM status and TM stage');

  itemCmd
    .command('create')
    .requiredOption('-p, --project <slug>', 'Project slug')
    .requiredOption('-t, --title <title>', 'Work item title')
    .option('--ref <ref>', 'External tracker ref (e.g. LIN-42, PROJ-123)')
    .option('--group <label>', 'Optional Epic / Project label')
    .option('--status <status>', `PM status (${ITEM_STATUSES.join('|')})`, 'backlog')
    .option('--priority <prio>', `Priority (${PRIORITIES.join('|')})`, 'medium')
    .option('--ac <text>', 'Acceptance criteria summary', '')
    .option('--json', 'Output JSON')
    .action(
      (opts: {
        project: string;
        title: string;
        ref?: string;
        group?: string;
        status: ItemStatus;
        priority: Priority;
        ac: string;
        json?: boolean;
      }) => {
        const item = withLedger((l) =>
          l.createItem({
            project: opts.project,
            title: opts.title,
            ref: opts.ref,
            group: opts.group,
            status: opts.status,
            priority: opts.priority,
            ac: opts.ac
          })
        );
        if (opts.json) {
          console.log(JSON.stringify(item, null, 2));
          return;
        }
        console.log(chalk.green(`Created ${item.id} [${item.project}] ${item.title}`));
      }
    );

  itemCmd
    .command('list')
    .option('-p, --project <slug>', 'Filter by project')
    .option('--status <status>', 'Filter by PM status')
    .option('--stage <stage>', 'Filter by TM stage')
    .option('--json', 'Output JSON')
    .action(
      (opts: {
        project?: string;
        status?: ItemStatus;
        stage?: ItemStage;
        json?: boolean;
      }) => {
        const items = withLedger((l) =>
          l.listItems({
            project: opts.project,
            status: opts.status,
            stage: opts.stage
          })
        );
        if (opts.json) {
          console.log(JSON.stringify(items, null, 2));
          return;
        }
        if (items.length === 0) {
          console.log(chalk.dim('No work items found.'));
          return;
        }
        for (const i of items) {
          const ref = i.ref ? `${i.ref} ` : '';
          console.log(
            `${chalk.cyan(i.id)} [${i.project}] status=${i.status.padEnd(11)} stage=${i.stage.padEnd(8)} ${ref}${i.title}`
          );
        }
      }
    );

  itemCmd
    .command('show')
    .argument('<id>', 'Work item ID')
    .option('--json', 'Output JSON')
    .action((id: string, opts: { json?: boolean }) => {
      const data = withLedger((l) => {
        const item = l.getItem(id);
        if (!item) throw new Error(`Work item "${id}" not found.`);
        const tasks = l.listTasks({ item_id: id });
        return { item, tasks };
      });
      if (opts.json) {
        console.log(JSON.stringify(data, null, 2));
        return;
      }
      console.log(`${chalk.bold(data.item.id)} ${data.item.title}`);
      console.log(
        `  project=${data.item.project} ref=${data.item.ref ?? '-'} status=${data.item.status} stage=${data.item.stage}`
      );
      if (data.item.ac) console.log(`  ac: ${data.item.ac}`);
      for (const t of data.tasks) {
        console.log(`  - ${t.id} [${t.status}] (${t.role}/${t.stage}) ${t.title}`);
      }
    });

  itemCmd
    .command('status')
    .description('PM-owned mutation: update delivery status')
    .argument('<id>', 'Work item ID')
    .argument('<status>', `New status (${ITEM_STATUSES.join('|')})`)
    .option('--priority <prio>', `Priority (${PRIORITIES.join('|')})`)
    .option('--ac <text>', 'Update acceptance criteria')
    .option('--reason <text>', 'Blocker reason')
    .action(
      (
        id: string,
        status: ItemStatus,
        opts: { priority?: Priority; ac?: string; reason?: string }
      ) => {
        const updated = withLedger((l) =>
          l.setItemStatus(id, status, {
            priority: opts.priority,
            ac: opts.ac,
            reason: opts.reason
          })
        );
        console.log(chalk.green(`${updated.id} status -> ${updated.status}`));
      }
    );

  itemCmd
    .command('stage')
    .description('TM-owned mutation: update rc-flow engineering stage')
    .argument('<id>', 'Work item ID')
    .argument('<stage>', `New stage (${ITEM_STAGES.join('|')})`)
    .option('--change <changeId>', 'Link rc-flow specs/changes/<id>')
    .option('--reason <text>', 'Blocker reason to flag for PM')
    .option('--json', 'Output JSON')
    .action(
      (
        id: string,
        stage: ItemStage,
        opts: { change?: string; reason?: string; json?: boolean }
      ) => {
        const res = withLedger((l) =>
          l.setItemStage(id, stage, {
            change_id: opts.change,
            reason: opts.reason
          })
        );
        if (opts.json) {
          console.log(JSON.stringify(res, null, 2));
          return;
        }
        console.log(chalk.green(`${res.item.id} stage -> ${res.item.stage}`));
        for (const h of res.hints) {
          console.log(chalk.yellow(`  hint: ${h.message}`));
        }
      }
    );

  // --- task ---
  const taskCmd = program
    .command('task')
    .description('Manage TM execution DAG tasks (beads-style ready/claim/close)');

  taskCmd
    .command('create')
    .requiredOption('-i, --item <id>', 'Parent work item ID')
    .requiredOption('-t, --title <title>', 'Task title')
    .requiredOption('-r, --role <role>', `Worker role (${WORKER_ROLES.join('|')})`)
    .requiredOption('-s, --stage <stage>', `Stage (${TASK_STAGES.join('|')})`)
    .option('--caps <csv>', 'Required node capabilities (e.g. gpu,cuda)')
    .option('--node <name>', 'Explicit target node')
    .option('--after <csv>', 'Comma-separated blocking task IDs')
    .option('--json', 'Output JSON')
    .action(
      (opts: {
        item: string;
        title: string;
        role: WorkerRole;
        stage: TaskStage;
        caps?: string;
        node?: string;
        after?: string;
        json?: boolean;
      }) => {
        const task = withLedger((l) =>
          l.createTask({
            item_id: opts.item,
            title: opts.title,
            role: opts.role,
            stage: opts.stage,
            caps: splitCsv(opts.caps),
            node: opts.node,
            blocked_by: splitCsv(opts.after)
          })
        );
        if (opts.json) {
          console.log(JSON.stringify(task, null, 2));
          return;
        }
        console.log(
          chalk.green(`Created ${task.id} (${task.item_id} -> ${task.role}/${task.stage})`)
        );
      }
    );

  taskCmd
    .command('ready')
    .option('-i, --item <id>', 'Filter by work item')
    .option('-r, --role <role>', 'Filter by role')
    .option('--json', 'Output JSON')
    .action((opts: { item?: string; role?: WorkerRole; json?: boolean }) => {
      const ready = withLedger((l) =>
        l.listReadyTasks({ item_id: opts.item, role: opts.role })
      );
      if (opts.json) {
        console.log(JSON.stringify(ready, null, 2));
        return;
      }
      if (ready.length === 0) {
        console.log(chalk.dim('No ready tasks.'));
        return;
      }
      for (const t of ready) {
        console.log(
          `${chalk.cyan(t.id)} (${t.item_id}) ${t.role.padEnd(10)} ${t.stage.padEnd(8)} ${t.title}`
        );
      }
    });

  taskCmd
    .command('claim')
    .argument('<id>', 'Task ID')
    .option('--node <name>', 'Node name')
    .option('--pane <name>', 'Pane name')
    .action((id: string, opts: { node?: string; pane?: string }) => {
      const res = withLedger((l) => l.claimTask(id, opts));
      if (!res.claimed) {
        throw new Error(res.reason ?? `Failed to claim ${id}`);
      }
      console.log(chalk.green(`Claimed ${id}`));
    });

  taskCmd
    .command('close')
    .argument('<id>', 'Task ID')
    .option('--failed', 'Mark task as failed instead of done')
    .option('--result <summary>', 'Outcome summary')
    .option('--cleanup', 'Also stop/remove worker pane and remove temporary worktree')
    .option('--json', 'Output JSON')
    .action(
      async (
        id: string,
        opts: {
          failed?: boolean;
          result?: string;
          cleanup?: boolean;
          json?: boolean;
        }
      ) => {
        const res = withLedger((l) =>
          l.closeTask(id, {
            status: opts.failed ? 'failed' : 'done',
            result: opts.result
          })
        );
        const cleaned = opts.cleanup
          ? await cleanupClosedTaskResources({ taskId: id })
          : undefined;
        if (opts.json) {
          console.log(JSON.stringify({ ...res, cleaned }, null, 2));
          return;
        }
        console.log(chalk.green(`Closed ${id} (${res.task.status})`));
        if (res.unblocked.length > 0) {
          console.log(chalk.cyan(`  unblocked: ${res.unblocked.join(', ')}`));
        }
        if (cleaned?.removedPane) {
          console.log(chalk.dim(`  removed pane: ${cleaned.removedPane}`));
        }
        if (cleaned?.removedWorktree) {
          console.log(chalk.dim(`  removed worktree: ${cleaned.removedWorktree}`));
        }
      }
    );

  // --- remember & prime ---
  program
    .command('remember')
    .description('Store a persistent decision, preference, or lesson in ledger')
    .argument('<fact>', 'Memory text to store')
    .option('--scope <scope>', 'global | project:<slug> | item:<id>', 'global')
    .option('--kind <kind>', 'decision | preference | lesson', 'lesson')
    .action(
      (
        fact: string,
        opts: { scope: string; kind: 'decision' | 'preference' | 'lesson' }
      ) => {
        const entry = withLedger((l) => l.remember(fact, opts));
        console.log(chalk.green(`Saved memory #${entry.id} [${entry.kind}/${entry.scope}]`));
      }
    );

  program
    .command('prime')
    .description('Print compact cross-session context briefing for a role pane')
    .option('-r, --role <role>', `Role (${ROLES.join('|')})`, 'tm')
    .option('-p, --project <slug>', 'Focus project slug')
    .action((opts: { role: RoleName; project?: string }) => {
      const output = withLedger((l) =>
        l.buildPrimeContext({ role: opts.role, project: opts.project })
      );
      process.stdout.write(output);
    });

  // --- gate ---
  const gateCmd = program
    .command('gate')
    .description('Evaluate ~/.team/gates.yaml policy (allow vs ask)');

  gateCmd
    .command('check')
    .option('-p, --project <slug>', 'Project slug for autonomy lookup')
    .option('--verdict <v>', 'APPROVE | REVISE | BLOCK', 'APPROVE')
    .option('--lint-failed', 'Indicate rc lint did not pass')
    .option('--files <csv>', 'Comma-separated changed file paths')
    .option('--breaking', 'Change includes breaking change')
    .option('--new-deps', 'Change adds new external dependencies')
    .option('--json', 'Output JSON')
    .action(
      async (opts: {
        project?: string;
        verdict: GateVerdict;
        lintFailed?: boolean;
        files?: string;
        breaking?: boolean;
        newDeps?: boolean;
        json?: boolean;
      }) => {
        const res = await runEngineeringGateCheck({
          project: opts.project,
          verdict: opts.verdict,
          lintPassed: !opts.lintFailed,
          files: splitCsv(opts.files),
          breaking: opts.breaking,
          newDeps: opts.newDeps
        });
        if (opts.json) {
          console.log(JSON.stringify(res, null, 2));
          return;
        }
        const badge =
          res.decision === 'allow' ? chalk.green('ALLOW') : chalk.yellow('ASK');
        console.log(`Gate decision: ${badge}`);
        for (const r of res.reasons) console.log(`  - ${r}`);
      }
    );

  gateCmd
    .command('action')
    .argument('<action>', `External action (${EXTERNAL_ACTIONS.join('|')})`)
    .option('-p, --project <slug>', 'Project slug')
    .option('--json', 'Output JSON')
    .action(
      async (
        action: ExternalAction,
        opts: { project?: string; json?: boolean }
      ) => {
        const res = await runExternalGateCheck({
          action,
          project: opts.project
        });
        if (opts.json) {
          console.log(JSON.stringify(res, null, 2));
          return;
        }
        const badge =
          res.decision === 'allow' ? chalk.green('ALLOW') : chalk.yellow('ASK');
        console.log(`Action "${action}": ${badge}`);
        for (const r of res.reasons) console.log(`  - ${r}`);
      }
    );

  // --- tracker ---
  const trackerCmd = program
    .command('tracker')
    .description('Sync external issues via configured Linear/GitHub/GitLab/Jira adapter');

  trackerCmd
    .command('list')
    .requiredOption('-p, --project <slug>', 'Registered project slug')
    .option('--limit <n>', 'Max issues to fetch', '20')
    .option('--json', 'Output JSON')
    .action(async (opts: { project: string; limit: string; json?: boolean }) => {
      const issues = await runTrackerList({
        project: opts.project,
        limit: Number.parseInt(opts.limit, 10)
      });
      if (opts.json) {
        console.log(JSON.stringify(issues, null, 2));
        return;
      }
      if (issues.length === 0) {
        console.log(chalk.dim('No external issues returned.'));
        return;
      }
      for (const i of issues) {
        console.log(
          `${chalk.cyan(i.ref.padEnd(10))} ${i.status.padEnd(11)} ${i.title}`
        );
      }
    });

  trackerCmd
    .command('import')
    .requiredOption('-p, --project <slug>', 'Registered project slug')
    .argument('<ref>', 'External issue ref (e.g. ENG-42, #12, PROJ-123)')
    .option('--json', 'Output JSON')
    .action(async (ref: string, opts: { project: string; json?: boolean }) => {
      const res = await runTrackerImport({ project: opts.project, ref });
      if (opts.json) {
        console.log(JSON.stringify(res, null, 2));
        return;
      }
      const verb = res.created ? 'Imported' : 'Updated';
      console.log(
        chalk.green(`${verb} ${res.item.id} <- ${res.issue.ref} (${res.item.status}): ${res.item.title}`)
      );
    });

  trackerCmd
    .command('comment')
    .argument('<itemId>', 'Work item ID (e.g. WI-001)')
    .argument('<body>', 'Comment text to post externally')
    .option('--approved', 'Confirm human Lead approval when gates.yaml returns ask')
    .option('--json', 'Output JSON')
    .action(
      async (
        itemId: string,
        body: string,
        opts: { approved?: boolean; json?: boolean }
      ) => {
        const res = await runTrackerComment({
          itemId,
          body,
          approved: opts.approved
        });
        if (opts.json) {
          console.log(JSON.stringify(res, null, 2));
          return;
        }
        if (!res.sent) {
          console.log(
            chalk.yellow(
              `Gate ASK for commenting on ${res.ref}. Re-run with --approved after Lead sign-off.`
            )
          );
          for (const r of res.gate.reasons) console.log(`  - ${r}`);
          process.exitCode = 2;
          return;
        }
        console.log(chalk.green(`Posted comment to ${res.ref}.`));
      }
    );

  trackerCmd
    .command('sync')
    .description('Push Work Item PM status back to external tracker (gated by gates.yaml)')
    .argument('<itemId>', 'Work item ID (e.g. WI-001)')
    .option('--approved', 'Confirm human Lead approval when gates.yaml returns ask')
    .option('--json', 'Output JSON')
    .action(
      async (
        itemId: string,
        opts: { approved?: boolean; json?: boolean }
      ) => {
        const res = await runTrackerSync({
          itemId,
          approved: opts.approved
        });
        if (opts.json) {
          console.log(JSON.stringify(res, null, 2));
          return;
        }
        if (!res.synced) {
          console.log(
            chalk.yellow(
              `Gate ASK for syncing ${res.ref}. Re-run with --approved after Lead sign-off.`
            )
          );
          for (const r of res.gate.reasons) console.log(`  - ${r}`);
          process.exitCode = 2;
          return;
        }
        console.log(chalk.green(`Synced ${res.ref} -> ${res.status}.`));
      }
    );

  // --- runtime (up / down / attach / clean / status / spawn / send) ---
  program
    .command('up')
    .description('Start or rearrange persistent PM and TM panes via herdr-core')
    .argument('[role]', 'Optional single role to target (pm|tm)')
    .option('--pm <agent>', 'Override agent CLI for PM')
    .option('--tm <agent>', 'Override agent CLI for TM')
    .option('--layout <mode>', `Pane layout for herdr-app / hc-tui (${LAYOUT_MODES.join('|')})`)
    .option('--restart', 'Restart target pane(s) even if already running')
    .option('--greet', 'Send an optional startup greeting prompt after launch')
    .action(
      async (
        role: string | undefined,
        opts: {
          pm?: string;
          tm?: string;
          layout?: LayoutMode;
          restart?: boolean;
          greet?: boolean;
        }
      ) => {
        let roles: PersistentRole[] | undefined;
        if (role !== undefined) {
          if (role !== 'pm' && role !== 'tm') {
            throw new Error(`Invalid role "${role}". Expected "pm" or "tm".`);
          }
          roles = [role];
        }
        const res = await runUp({
          roles,
          pmAgent: opts.pm,
          tmAgent: opts.tm,
          layout: opts.layout,
          restart: opts.restart,
          greet: opts.greet
        });
        for (const p of res.panes) {
          const label = p.role.toUpperCase();
          const addr = p.address ? ` [${p.address}]` : '';
          const greetTag =
            p.greeting === 'sent'
              ? ' (greeted)'
              : p.greeting === 'blocked'
                ? chalk.yellow(' (blocked: approve folder trust once in this tab)')
                : '';
          console.log(
            chalk.green(`Pane "${label}"${addr} ${p.action} (${p.agent})`) + greetTag
          );
        }
        if (res.pruned.length > 0) {
          const prunedLabels = res.pruned.map((s) =>
            s.replace(/^(pm|tm)\b/i, (m) => m.toUpperCase())
          );
          console.log(chalk.dim(`Cleaned finished panes: ${prunedLabels.join(', ')}`));
        }
        if (res.arrangedInApp) {
          console.log(chalk.cyan(`Arranged in herdr-app (layout=${res.layout}).`));
        } else if (res.arrangedViaLabels) {
          console.log(
            chalk.cyan(
              `Arranged via herdr-core labels (layout=${res.layout}). Open panes in "hc-tui" or run "rct attach pm" / "rct attach tm".`
            )
          );
        } else if (res.layout !== 'headless') {
          console.log(
            chalk.dim('Headless mode: open panes via "hc-tui", "hc", or "rct attach pm" / "rct attach tm".')
          );
        }
      }
    );

  program
    .command('down')
    .description('Stop and remove managed PM/TM panes via herdr-core')
    .argument('[role]', 'Optional single role to stop (pm|tm)')
    .option('--all', 'Also stop active dev-*/ds-*/qa-* worker panes')
    .action(async (role: string | undefined, opts: { all?: boolean }) => {
      let roles: PersistentRole[] | undefined;
      if (role !== undefined) {
        if (role !== 'pm' && role !== 'tm') {
          throw new Error(`Invalid role "${role}". Expected "pm" or "tm".`);
        }
        roles = [role];
      }
      const res = await runDown({ roles, all: opts.all });
      const stoppedLabels = res.stopped.map((name) =>
        name === 'pm' || name === 'tm' ? name.toUpperCase() : name
      );
      console.log(
        stoppedLabels.length > 0
          ? chalk.green(`Stopped & removed panes: ${stoppedLabels.join(', ')}`)
          : chalk.dim('No live managed panes were running.')
      );
      if (res.pruned.length > 0) {
        const prunedLabels = res.pruned.map((s) =>
          s.replace(/^(pm|tm)\b/i, (m) => m.toUpperCase())
        );
        console.log(chalk.dim(`Cleaned finished panes: ${prunedLabels.join(', ')}`));
      }
    });

  program
    .command('attach')
    .description('Attach interactively to a Herdr pane (press Ctrl+\\ to detach)')
    .argument('<pane>', 'Pane name or address (e.g. pm, tm, dev-t-001)')
    .action(async (pane: string) => {
      const code = await runAttach({ pane });
      if (code !== 0) process.exitCode = code;
    });

  program
    .command('clean')
    .description('Remove finished zombie Herdr panes and optional stale worktrees')
    .option('--worktrees', 'Also remove .worktrees/* for done/failed tasks')
    .action(async (opts: { worktrees?: boolean }) => {
      const res = await runClean({ worktrees: opts.worktrees });
      console.log(
        `Removed finished panes: ${res.removedPanes.length}, worktrees: ${res.removedWorktrees.length}`
      );
      for (const p of res.removedPanes) console.log(`  - pane: ${p}`);
      for (const w of res.removedWorktrees) console.log(`  - worktree: ${w}`);
    });

  program
    .command('status')
    .description('Show unified PM/TM ledger, rc-flow repo snapshots, and live Herdr panes')
    .option('--json', 'Output JSON')
    .action(async (opts: { json?: boolean }) => {
      const report = await runStatus();
      if (opts.json) {
        console.log(JSON.stringify(report, null, 2));
        return;
      }
      console.log(chalk.bold(`Team home: ${report.home}`));
      console.log(
        `Items: ${report.items.length} | Ready tasks: ${report.readyTasks.length} | Claimed: ${report.claimedTasks.length} | Live panes: ${report.panes.length}`
      );
      for (const item of report.items) {
        const ref = item.ref ? `[${item.ref}] ` : '';
        console.log(
          `  ${chalk.cyan(item.id)} (${item.project}) PM:${item.status.padEnd(11)} TM:${item.stage.padEnd(8)} ${ref}${item.title}`
        );
      }
      if (report.panes.length > 0) {
        console.log(chalk.bold('\nPanes:'));
        for (const p of report.panes) {
          const agentCol = p.agent ? `${p.agent.padEnd(13)} ` : '';
          console.log(`  ${p.name.padEnd(18)} ${agentCol}${p.state}`);
        }
      }
    });

  program
    .command('spawn')
    .description('Spawn an ephemeral worker pane (dev|ds|qa) on a matching node')
    .requiredOption('-r, --role <role>', `Worker role (${WORKER_ROLES.join('|')})`)
    .requiredOption('-p, --project <slug>', 'Registered project slug')
    .option('-t, --task <taskId>', 'Task ID to claim and bind')
    .option('--node <name>', 'Explicit node from nodes.yaml')
    .option('--caps <csv>', 'Required node capabilities (e.g. gpu,cuda)')
    .option('--agent <cli>', 'One-off agent CLI override (claude|codex|copilot|agy)')
    .option('--name <pane>', 'Custom pane name')
    .option('--no-greet', 'Skip sending initial kickoff prompt to worker pane')
    .action(
      async (opts: {
        role: WorkerRole;
        project: string;
        task?: string;
        node?: string;
        caps?: string;
        agent?: string;
        name?: string;
        greet?: boolean;
      }) => {
        const res = await runSpawn({
          role: opts.role,
          project: opts.project,
          taskId: opts.task,
          node: opts.node,
          caps: splitCsv(opts.caps),
          agent: opts.agent,
          name: opts.name,
          greet: opts.greet
        });
        console.log(
          chalk.green(
            `Spawned "${res.pane}" (${res.role} via ${res.agent} on ${res.node}) cwd=${res.cwd}`
          )
        );
        console.log(
          chalk.dim(
            `  brief=${res.briefPath} kickoff=${res.kickoffSent ? 'sent' : 'pending'}`
          )
        );
      }
    );

  program
    .command('send')
    .description('Send an idle-guarded message to a Herdr pane')
    .argument('<pane>', 'Target pane name (e.g. pm, tm, dev-t-001)')
    .argument('<message>', 'Short notification or handoff line')
    .option('--force', 'Bypass idle state guard')
    .action(async (pane: string, message: string, opts: { force?: boolean }) => {
      await runSend({ pane, message, force: opts.force });
      console.log(chalk.green(`Sent to "${pane}".`));
    });

  return program;
}

export async function runCli(argv: string[]): Promise<void> {
  const program = buildProgram();
  try {
    await program.parseAsync(argv);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(chalk.red(`Error: ${msg}`));
    process.exitCode = 1;
  }
}
