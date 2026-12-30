import fs from 'node:fs/promises';
import path from 'node:path';
import type { LayoutMode, WorkerRole } from '../core/config-schema.js';
import {
  fileExists,
  readNodesConfig,
  readProjectsConfig,
  readTeamConfig,
  resolveRoleAgent
} from '../core/config-store.js';
import { TeamLedger, type ExecutionTask, type WorkItem } from '../core/ledger.js';
import { assertProjectAllowed, getTeamPaths } from '../core/paths.js';
import {
  inspectRcFlowRepo,
  type RcFlowRepoSnapshot
} from '../core/rc-flow-bridge.js';
import {
  SystemCommandRunner,
  type CommandRunner
} from '../drivers/command-runner.js';
import { HerdrAppDriver } from '../drivers/herdr-app.js';
import {
  HerdrDriver,
  selectNode,
  type PaneInfo,
  type PaneState
} from '../drivers/herdr.js';
import {
  createWorkerWorktree,
  removeWorkerWorktree
} from '../drivers/worktree.js';

export type PersistentRole = 'pm' | 'tm';

export interface UpPaneResult {
  role: PersistentRole;
  pane: string;
  address?: string;
  agent: string;
  action: 'started' | 'reused' | 'restarted';
  greeting: 'sent' | 'blocked' | 'skipped';
}

export interface UpResult {
  panes: UpPaneResult[];
  layout: LayoutMode;
  arrangedInApp: boolean;
  arrangedViaLabels: boolean;
  pruned: string[];
}

function buildBootstrapGreetingPrompt(role: PersistentRole): string {
  const tag = role.toUpperCase();
  return `Bootstrap as ${tag}: read ~/.team/AGENTS.md and ~/.team/roles/${role}.md, run "rct prime -r ${role}", and greet the user in 2 concise lines starting with [${tag}].`;
}

export async function runUp(opts: {
  home?: string;
  roles?: PersistentRole[];
  pmAgent?: string;
  tmAgent?: string;
  layout?: LayoutMode;
  restart?: boolean;
  greet?: boolean;
  greetTimeoutMs?: number;
  runner?: CommandRunner;
} = {}): Promise<UpResult> {
  const paths = getTeamPaths(opts.home);
  if (!(await fileExists(paths.home))) {
    throw new Error(
      `State directory "${paths.home}" is not initialized. Run "rct init" first.`
    );
  }
  const config = await readTeamConfig(paths);
  const layout: LayoutMode = opts.layout ?? config.layout ?? 'tab';
  const driver = new HerdrDriver({ bin: config.herdr, runner: opts.runner });
  await driver.assertAvailable();
  const appDriver = new HerdrAppDriver({ runner: opts.runner });
  const appAvailable =
    layout !== 'headless' && (await appDriver.isAvailable());

  const targetRoles: PersistentRole[] =
    opts.roles && opts.roles.length > 0 ? opts.roles : ['pm', 'tm'];

  // Clean finished zombie panes for targeted roles before checking live panes
  const pruned = await driver.pruneFinishedPanes(targetRoles);

  const livePanes = await driver.listPanes();
  const liveByName = new Map<string, PaneInfo>();
  for (const p of livePanes) {
    if (p.lifecycle === 'live') {
      liveByName.set(p.name, p);
    }
  }

  const willHavePm = targetRoles.includes('pm') || liveByName.has('pm');
  const willHaveTm = targetRoles.includes('tm') || liveByName.has('tm');
  const splitPairActive = layout === 'split' && willHavePm && willHaveTm;

  const desiredLabelsFor = (role: PersistentRole): Record<string, string> => {
    const label = role.toUpperCase();
    return {
      'herdr.tab': splitPairActive ? 'PM | TM' : label,
      'herdr.title': label
    };
  };

  const results: UpPaneResult[] = [];
  const spawnedWithLabels = new Map<PersistentRole, Record<string, string>>();
  for (const role of targetRoles) {
    const override = role === 'pm' ? opts.pmAgent : opts.tmAgent;
    const resolved = resolveRoleAgent(config, role, override);
    const existing = liveByName.get(role);

    if (existing && !opts.restart) {
      results.push({
        role,
        pane: role,
        address: existing.address,
        agent: existing.agent ?? resolved.agent,
        action: 'reused',
        greeting: 'skipped'
      });
      continue;
    }

    if (existing && opts.restart) {
      const target = existing.address ?? existing.name;
      await driver.killPane(target);
      await driver.removePane(target);
    }

    const spawnLabels =
      !appAvailable && layout !== 'headless'
        ? desiredLabelsFor(role)
        : undefined;

    const spawned = await driver.spawnPane({
      name: role,
      command: resolved.command,
      args: resolved.args,
      cwd: paths.home,
      labels: spawnLabels
    });
    if (spawnLabels) {
      spawnedWithLabels.set(role, spawnLabels);
    }

    let address = spawned.address;
    if (!address) {
      const refreshed = (await driver.listPanes()).find(
        (p) => p.name === role && p.lifecycle === 'live'
      );
      address = refreshed?.address;
    }

    let greeting: UpPaneResult['greeting'] = 'skipped';
    if (opts.greet === true) {
      const state: PaneState = await driver.waitForInitialState(role, {
        timeoutMs: opts.greetTimeoutMs ?? 8000
      });
      if (state === 'idle') {
        await driver.sendPrompt(role, buildBootstrapGreetingPrompt(role), {
          requireIdle: false
        });
        greeting = 'sent';
      } else if (state === 'blocked') {
        greeting = 'blocked';
      }
    }

    results.push({
      role,
      pane: role,
      address,
      agent: resolved.agent,
      action: existing ? 'restarted' : 'started',
      greeting
    });
  }

  // Resolve current addresses for pm and tm (including an untouched sibling when targeting one role)
  const latestLive = await driver.listPanes();
  const pmLive = latestLive.find((p) => p.name === 'pm' && p.lifecycle === 'live');
  const tmLive = latestLive.find((p) => p.name === 'tm' && p.lifecycle === 'live');
  const pmRes = results.find((r) => r.role === 'pm');
  const tmRes = results.find((r) => r.role === 'tm');
  const pmAddr = pmRes?.address ?? pmLive?.address;
  const tmAddr = tmRes?.address ?? tmLive?.address;

  const arrangedInApp = appAvailable
    ? await appDriver.arrangeRolePanes({
        pmAddr:
          targetRoles.includes('pm') || layout === 'split' ? pmAddr : undefined,
        tmAddr:
          targetRoles.includes('tm') || layout === 'split' ? tmAddr : undefined,
        layout
      })
    : false;

  let arrangedViaLabels = false;
  if (!arrangedInApp && layout !== 'headless') {
    const pmTarget = pmAddr ?? (pmRes || pmLive ? 'pm' : undefined);
    const tmTarget = tmAddr ?? (tmRes || tmLive ? 'tm' : undefined);
    const hasBothLive = Boolean(pmTarget && tmTarget);
    const targets: Array<{ role: PersistentRole; target?: string }> = [
      { role: 'pm', target: pmTarget },
      { role: 'tm', target: tmTarget }
    ];
    for (const entry of targets) {
      if (!entry.target) continue;
      const roleLabel = entry.role.toUpperCase();
      const desired: Record<string, string> = {
        'herdr.tab': layout === 'split' && hasBothLive ? 'PM | TM' : roleLabel,
        'herdr.title': roleLabel
      };
      const already = spawnedWithLabels.get(entry.role);
      const matchesSpawned =
        already !== undefined &&
        already['herdr.tab'] === desired['herdr.tab'] &&
        already['herdr.title'] === desired['herdr.title'];
      if (!matchesSpawned) {
        await driver.setLabels(entry.target, desired);
      }
      arrangedViaLabels = true;
    }
  }

  return {
    panes: results,
    layout,
    arrangedInApp,
    arrangedViaLabels,
    pruned
  };
}

export async function runDown(opts: {
  home?: string;
  roles?: PersistentRole[];
  all?: boolean;
  runner?: CommandRunner;
} = {}): Promise<{ stopped: string[]; pruned: string[] }> {
  const paths = getTeamPaths(opts.home);
  const config = await readTeamConfig(paths);
  const driver = new HerdrDriver({ bin: config.herdr, runner: opts.runner });
  const panes = await driver.listPanes();
  const targetRoles =
    opts.roles && opts.roles.length > 0 ? new Set<string>(opts.roles) : null;

  const stopped: string[] = [];
  for (const pane of panes) {
    const isPersistentTarget = targetRoles
      ? targetRoles.has(pane.name)
      : pane.name === 'pm' || pane.name === 'tm';
    const isWorkerTarget =
      Boolean(opts.all) &&
      (pane.name.startsWith('dev-') ||
        pane.name.startsWith('ds-') ||
        pane.name.startsWith('qa-'));

    if (isPersistentTarget || isWorkerTarget) {
      const target = pane.address ?? pane.name;
      await driver.killPane(target);
      await driver.removePane(target);
      stopped.push(pane.name);
    }
  }

  const pruned = await driver.pruneFinishedPanes(
    targetRoles ? Array.from(targetRoles) : ['pm', 'tm']
  );

  return { stopped, pruned };
}

export async function runAttach(opts: {
  home?: string;
  pane: string;
  runner?: CommandRunner;
}): Promise<number> {
  const paths = getTeamPaths(opts.home);
  const config = await readTeamConfig(paths);
  const driver = new HerdrDriver({ bin: config.herdr, runner: opts.runner });
  return driver.attachPane(opts.pane);
}

export interface SpawnWorkerResult {
  pane: string;
  role: WorkerRole;
  agent: string;
  node: string;
  cwd: string;
  worktree?: string;
  briefPath: string;
  kickoffSent: boolean;
}

export async function runSpawn(opts: {
  home?: string;
  role: WorkerRole;
  project: string;
  taskId?: string;
  node?: string;
  caps?: string[];
  agent?: string;
  name?: string;
  greet?: boolean;
  greetTimeoutMs?: number;
  runner?: CommandRunner;
}): Promise<SpawnWorkerResult> {
  const paths = getTeamPaths(opts.home);
  const config = await readTeamConfig(paths);
  const projects = await readProjectsConfig(paths);
  const nodes = await readNodesConfig(paths);
  const runner = opts.runner ?? new SystemCommandRunner();

  const allowed = assertProjectAllowed(opts.project, projects);
  const ledger = new TeamLedger(paths.ledgerDb, paths.ledgerJsonl);

  try {
    const task = opts.taskId ? ledger.getTask(opts.taskId) : null;
    if (opts.taskId && !task) {
      throw new Error(`Task "${opts.taskId}" not found.`);
    }
    const parentItem = task ? ledger.getItem(task.item_id) : null;

    const claimedAll = ledger
      .listTasks({ status: 'claimed' })
      .filter((t) => t.id !== opts.taskId);

    // Enforce global max_workers on execution roles only (dev + ds).
    // Read-only `qa` workers are exempt to avoid review/gate deadlocks.
    if (opts.role !== 'qa') {
      const activeExec = claimedAll.filter(
        (t) => t.role === 'dev' || t.role === 'ds'
      );
      if (activeExec.length >= config.max_workers) {
        const activeList = activeExec
          .map((t) => `${t.id}(${t.role}:${t.pane ?? '-'})`)
          .join(', ');
        throw new Error(
          `Active execution workers (${activeExec.length}/${config.max_workers}) reached max_workers limit (qa is exempt). Active: ${activeList}`
        );
      }
    }

    const activePerNode: Record<string, number> = {};
    for (const t of claimedAll) {
      if (t.node && t.role !== 'qa') {
        activePerNode[t.node] = (activePerNode[t.node] ?? 0) + 1;
      }
    }

    const requiredCaps = opts.caps ?? task?.caps ?? [];
    const chosenNode = selectNode(
      nodes,
      requiredCaps,
      opts.node ?? task?.node ?? undefined,
      opts.role === 'qa' ? {} : activePerNode
    );

    if (
      opts.role !== 'qa' &&
      chosenNode.entry.max_jobs !== undefined &&
      (activePerNode[chosenNode.name] ?? 0) >= chosenNode.entry.max_jobs
    ) {
      throw new Error(
        `Node "${chosenNode.name}" reached its max_jobs limit (${activePerNode[chosenNode.name]}/${chosenNode.entry.max_jobs}).`
      );
    }

    const resolvedAgent = resolveRoleAgent(config, opts.role, opts.agent);

    const paneName =
      opts.name ??
      `${opts.role}-${(opts.taskId ?? `${opts.project}-${Date.now()}`).toLowerCase()}`;

    let cwd =
      chosenNode.entry.transport === 'ssh'
        ? chosenNode.entry.workdir ?? path.basename(allowed.path)
        : allowed.path;
    let worktreePath: string | undefined;

    // Only allocate a git worktree when a 2nd concurrent dev writes on the same local repo
    if (opts.role === 'dev' && chosenNode.entry.transport === 'local') {
      const activeDevOnProject = ledger
        .listTasks({ status: 'claimed', role: 'dev' })
        .filter((t) => {
          const item = ledger.getItem(t.item_id);
          return item?.project === opts.project && t.id !== opts.taskId;
        });
      if (activeDevOnProject.length > 0) {
        const wt = await createWorkerWorktree(allowed.path, paneName, runner);
        cwd = wt.path;
        worktreePath = wt.path;
      }
    }

    const driver = new HerdrDriver({ bin: config.herdr, runner });
    await driver.assertAvailable();

    // Write structured worker kickoff brief to ~/.team/inbox/
    await fs.mkdir(paths.inboxDir, { recursive: true });
    const briefFile = `task-${(opts.taskId ?? paneName).toLowerCase()}.md`;
    const briefPath = path.join(paths.inboxDir, briefFile);
    const roleTemplatePath = path.join(paths.rolesDir, `${opts.role}.md`);
    const briefLines = [
      `# Worker Kickoff Brief (${opts.role.toUpperCase()})`,
      '',
      `- **Role Instructions**: \`${roleTemplatePath}\``,
      `- **Project**: \`${opts.project}\` (\`${cwd}\`)`,
      `- **Node**: \`${chosenNode.name}\``,
      ...(task ? [`- **Task**: \`${task.id}\` (${task.stage}) — ${task.title}`] : []),
      ...(parentItem
        ? [
            `- **Work Item**: \`${parentItem.id}\`${parentItem.ref ? ` [${parentItem.ref}]` : ''} — ${parentItem.title}`,
            ...(parentItem.change_id ? [`- **rc-flow Change**: \`${parentItem.change_id}\``] : []),
            ...(parentItem.ac ? [`- **Acceptance Criteria**: ${parentItem.ac}`] : [])
          ]
        : []),
      '',
      '## Completion Handoff',
      ...(task
        ? [
            `1. Close task: \`rct task close ${task.id} --result "<summary + verification evidence>"\``,
            `2. Notify TM: \`rct send tm "${task.id} done: <short outcome>"\``
          ]
        : [`1. Notify TM when complete: \`rct send tm "${paneName} done"\``])
    ];
    await fs.writeFile(briefPath, `${briefLines.join('\n')}\n`, 'utf8');

    await driver.spawnPane({
      name: paneName,
      command: resolvedAgent.command,
      args: resolvedAgent.args,
      cwd,
      node: chosenNode
    });

    if (opts.taskId) {
      const claimed = ledger.claimTask(opts.taskId, {
        node: chosenNode.name,
        pane: paneName,
        worktree: worktreePath
      });
      if (!claimed.claimed && claimed.task?.status !== 'claimed') {
        throw new Error(claimed.reason ?? `Could not claim task ${opts.taskId}`);
      }
    }

    let kickoffSent = false;
    if (opts.greet !== false) {
      const state = await driver.waitForInitialState(paneName, {
        timeoutMs: opts.greetTimeoutMs ?? 6000
      });
      if (state === 'idle') {
        await driver.sendPrompt(
          paneName,
          `Read ${briefPath} and ${roleTemplatePath}, then begin.`,
          { requireIdle: false }
        );
        kickoffSent = true;
      }
    }

    return {
      pane: paneName,
      role: opts.role,
      agent: resolvedAgent.agent,
      node: chosenNode.name,
      cwd,
      worktree: worktreePath,
      briefPath,
      kickoffSent
    };
  } finally {
    ledger.close();
  }
}

export async function runClean(opts: {
  home?: string;
  worktrees?: boolean;
  runner?: CommandRunner;
} = {}): Promise<{ removedPanes: string[]; removedWorktrees: string[] }> {
  const paths = getTeamPaths(opts.home);
  const config = await readTeamConfig(paths);
  const runner = opts.runner ?? new SystemCommandRunner();
  const driver = new HerdrDriver({ bin: config.herdr, runner });

  const removedPanes = await driver.pruneFinishedPanes();
  const removedWorktrees: string[] = [];

  if (opts.worktrees) {
    const projects = await readProjectsConfig(paths);
    const ledger = new TeamLedger(paths.ledgerDb, paths.ledgerJsonl);
    try {
      const finishedTasks = [
        ...ledger.listTasks({ status: 'done' }),
        ...ledger.listTasks({ status: 'failed' })
      ];
      for (const task of finishedTasks) {
        if (!task.worktree) continue;
        const item = ledger.getItem(task.item_id);
        const repoPath = item ? projects.projects[item.project]?.path : undefined;
        if (!repoPath) continue;
        try {
          await fs.access(task.worktree);
          await removeWorkerWorktree(repoPath, task.worktree, runner);
          removedWorktrees.push(task.worktree);
        } catch {
          // Already removed
        }
      }
    } finally {
      ledger.close();
    }
  }

  return { removedPanes, removedWorktrees };
}

export async function cleanupClosedTaskResources(opts: {
  home?: string;
  taskId: string;
  runner?: CommandRunner;
}): Promise<{ removedPane?: string; removedWorktree?: string }> {
  const paths = getTeamPaths(opts.home);
  const config = await readTeamConfig(paths);
  const projects = await readProjectsConfig(paths);
  const runner = opts.runner ?? new SystemCommandRunner();
  const driver = new HerdrDriver({ bin: config.herdr, runner });
  const ledger = new TeamLedger(paths.ledgerDb, paths.ledgerJsonl);

  try {
    const task = ledger.getTask(opts.taskId);
    if (!task) return {};
    let removedPane: string | undefined;
    let removedWorktree: string | undefined;

    if (task.pane) {
      await driver.killPane(task.pane);
      await driver.removePane(task.pane);
      removedPane = task.pane;
    }

    if (task.worktree) {
      const item = ledger.getItem(task.item_id);
      const repoPath = item ? projects.projects[item.project]?.path : undefined;
      if (repoPath) {
        try {
          await fs.access(task.worktree);
          await removeWorkerWorktree(repoPath, task.worktree, runner);
          removedWorktree = task.worktree;
        } catch {
          // Already gone
        }
      }
    }

    return { removedPane, removedWorktree };
  } finally {
    ledger.close();
  }
}

export async function runSend(opts: {
  home?: string;
  pane: string;
  message: string;
  force?: boolean;
  runner?: CommandRunner;
}): Promise<void> {
  const paths = getTeamPaths(opts.home);
  const config = await readTeamConfig(paths);
  const driver = new HerdrDriver({ bin: config.herdr, runner: opts.runner });
  await driver.sendPrompt(opts.pane, opts.message, {
    requireIdle: !opts.force
  });
}

export interface TeamStatusReport {
  home: string;
  items: WorkItem[];
  readyTasks: ExecutionTask[];
  claimedTasks: ExecutionTask[];
  panes: PaneInfo[];
  repos: Record<string, RcFlowRepoSnapshot>;
}

export async function runStatus(opts: {
  home?: string;
  runner?: CommandRunner;
} = {}): Promise<TeamStatusReport> {
  const paths = getTeamPaths(opts.home);
  const config = await readTeamConfig(paths);
  const projects = await readProjectsConfig(paths);
  const driver = new HerdrDriver({ bin: config.herdr, runner: opts.runner });
  const ledger = new TeamLedger(paths.ledgerDb, paths.ledgerJsonl);

  try {
    const items = ledger.listItems();
    const readyTasks = ledger.listReadyTasks();
    const claimedTasks = ledger.listTasks({ status: 'claimed' });
    const panes = await driver.listPanes();
    const repos: Record<string, RcFlowRepoSnapshot> = {};

    for (const [slug, entry] of Object.entries(projects.projects)) {
      repos[slug] = await inspectRcFlowRepo(entry.path);
    }

    return {
      home: paths.home,
      items,
      readyTasks,
      claimedTasks,
      panes,
      repos
    };
  } finally {
    ledger.close();
  }
}
