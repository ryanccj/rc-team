import path from 'node:path';
import type { WorkerRole } from '../core/config-schema.js';
import {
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
import {
  HerdrDriver,
  selectNode,
  type PaneInfo
} from '../drivers/herdr.js';
import { createWorkerWorktree } from '../drivers/worktree.js';

export interface UpResult {
  panes: Array<{ role: 'pm' | 'tm'; pane: string; agent: string }>;
}

export async function runUp(opts: {
  home?: string;
  pmAgent?: string;
  tmAgent?: string;
  runner?: CommandRunner;
} = {}): Promise<UpResult> {
  const paths = getTeamPaths(opts.home);
  const config = await readTeamConfig(paths);
  const driver = new HerdrDriver({ bin: config.herdr, runner: opts.runner });
  const existing = new Set((await driver.listPanes()).map((p) => p.name));

  const started: UpResult['panes'] = [];
  const targets: Array<{ role: 'pm' | 'tm'; override?: string }> = [
    { role: 'pm', override: opts.pmAgent },
    { role: 'tm', override: opts.tmAgent }
  ];

  for (const target of targets) {
    const resolved = resolveRoleAgent(config, target.role, target.override);
    if (!existing.has(target.role)) {
      await driver.spawnPane({
        name: target.role,
        command: resolved.command,
        args: resolved.args,
        cwd: paths.home
      });
    }
    started.push({
      role: target.role,
      pane: target.role,
      agent: resolved.agent
    });
  }

  return { panes: started };
}

export async function runDown(opts: {
  home?: string;
  all?: boolean;
  runner?: CommandRunner;
} = {}): Promise<{ stopped: string[] }> {
  const paths = getTeamPaths(opts.home);
  const config = await readTeamConfig(paths);
  const driver = new HerdrDriver({ bin: config.herdr, runner: opts.runner });
  const panes = await driver.listPanes();

  const stopped: string[] = [];
  for (const pane of panes) {
    const isManaged =
      pane.name === 'pm' ||
      pane.name === 'tm' ||
      (opts.all &&
        (pane.name.startsWith('dev-') ||
          pane.name.startsWith('ds-') ||
          pane.name.startsWith('qa-')));
    if (isManaged) {
      await driver.killPane(pane.name);
      stopped.push(pane.name);
    }
  }
  return { stopped };
}

export interface SpawnWorkerResult {
  pane: string;
  role: WorkerRole;
  agent: string;
  node: string;
  cwd: string;
  worktree?: string;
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
    if (
      opts.role === 'dev' &&
      chosenNode.entry.transport === 'local'
    ) {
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

    return {
      pane: paneName,
      role: opts.role,
      agent: resolvedAgent.agent,
      node: chosenNode.name,
      cwd,
      worktree: worktreePath
    };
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
