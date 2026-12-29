import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runInit } from '../src/commands/init.js';
import { addNode, listNodes } from '../src/commands/node.js';
import { addProject, listProjects } from '../src/commands/project.js';
import { runSpawn, runStatus, runUp } from '../src/commands/runtime.js';
import { runUpdate } from '../src/commands/update.js';
import { runUse } from '../src/commands/use.js';
import { TeamLedger } from '../src/core/ledger.js';
import { getTeamPaths } from '../src/core/paths.js';
import type { CommandRunner } from '../src/drivers/command-runner.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('rc-team HQ lifecycle (init -> use -> project/node -> up/spawn -> update)', () => {
  it('initializes HQ, switches agents per role, spawns workers, and protects user edits on update', async () => {
    const home = await makeTempDir('rc-team-home-');
    const repo = await makeTempDir('rc-team-repo-');
    await fs.mkdir(path.join(repo, 'specs', 'changes', 'feat-1-demo'), {
      recursive: true
    });
    await fs.writeFile(
      path.join(repo, 'specs', 'changes', 'feat-1-demo', 'tasks.md'),
      '- [x] Setup\n- [ ] Ship\n',
      'utf8'
    );

    const initRes = await runInit({ home });
    expect(initRes.created.length).toBeGreaterThanOrEqual(9);

    // Multi-harness hot switching
    await runUse({ home, target: 'copilot' });
    const useRes = await runUse({ home, target: 'dev', agent: 'codex' });
    expect(useRes.globalAgent).toBe('copilot');
    expect(useRes.roles.dev.agent).toBe('codex');
    expect(useRes.roles.dev.source).toBe('role');
    expect(useRes.roles.pm.agent).toBe('copilot');

    // Register project & remote GPU node
    const proj = await addProject({
      home,
      projectPath: repo,
      name: 'demo-app',
      tracker: 'linear',
      forge: 'github'
    });
    expect((await listProjects({ home }))[proj.slug]?.tracker).toBe('linear');

    await addNode({
      home,
      name: 'gpu-01',
      ssh: 'jupyter-gpu-node',
      caps: ['gpu', 'cuda']
    });
    expect((await listNodes({ home }))['gpu-01']?.transport).toBe('ssh');

    // Create item & GPU research task
    const paths = getTeamPaths(home);
    const ledger = new TeamLedger(paths.ledgerDb, paths.ledgerJsonl);
    const item = ledger.createItem({
      project: 'demo-app',
      title: 'Optimize latency',
      status: 'todo'
    });
    const task = ledger.createTask({
      item_id: item.id,
      title: 'Profile GPU kernel',
      role: 'ds',
      stage: 'research',
      caps: ['gpu']
    });
    ledger.close();

    // Mocked Herdr CLI
    const calls: string[][] = [];
    const runner: CommandRunner = {
      async run(_file, args) {
        calls.push(args);
        if (args[0] === 'ls') {
          return { exitCode: 0, stdout: 'pm idle\ntm idle\n', stderr: '' };
        }
        return { exitCode: 0, stdout: 'ok\n', stderr: '' };
      }
    };

    const up = await runUp({ home, pmAgent: 'claude', runner });
    expect(up.panes.find((p) => p.role === 'pm')?.agent).toBe('claude');
    expect(up.panes.find((p) => p.role === 'tm')?.agent).toBe('copilot');

    const spawned = await runSpawn({
      home,
      role: 'ds',
      project: 'demo-app',
      taskId: task.id,
      agent: 'agy',
      runner
    });
    expect(spawned.node).toBe('gpu-01');
    expect(spawned.agent).toBe('agy');
    expect(
      calls.some(
        (c) =>
          c[0] === 'run' &&
          c.includes('--on') &&
          c.includes('jupyter-gpu-node') &&
          c.includes('agy')
      )
    ).toBe(true);

    const status = await runStatus({ home, runner });
    expect(status.repos['demo-app']?.initialized).toBe(true);
    expect(status.repos['demo-app']?.changes[0]?.completed).toBe(1);
    expect(status.claimedTasks.length).toBe(1);

    // Modify pm.md locally -> update must protect it
    const pmRolePath = path.join(paths.rolesDir, 'pm.md');
    await fs.appendFile(pmRolePath, '\n# Local Custom Rule\n', 'utf8');
    const upd = await runUpdate({ home });
    expect(upd.protected).toContain('pm.md');
    expect(await fs.readFile(pmRolePath, 'utf8')).toContain('Local Custom Rule');
  });

  it('enforces max_workers on dev/ds while exempting qa, and enforces per-node max_jobs', async () => {
    const home = await makeTempDir('rc-team-limits-');
    const repo = await makeTempDir('rc-team-repo-limits-');
    await runInit({ home });

    const paths = getTeamPaths(home);
    const configRaw = await fs.readFile(paths.config, 'utf8');
    await fs.writeFile(
      paths.config,
      configRaw.replace('max_workers: 3', 'max_workers: 2'),
      'utf8'
    );

    await addProject({ home, projectPath: repo, name: 'svc' });
    await addNode({
      home,
      name: 'gpu-01',
      ssh: 'gpu-host-1',
      caps: ['gpu'],
      maxJobs: 1
    });

    const ledger = new TeamLedger(paths.ledgerDb, paths.ledgerJsonl);
    const item = ledger.createItem({ project: 'svc', title: 'Train & ship', status: 'todo' });
    const tDev1 = ledger.createTask({ item_id: item.id, title: 'Dev 1', role: 'dev', stage: 'apply' });
    const tGpu1 = ledger.createTask({ item_id: item.id, title: 'GPU 1', role: 'ds', stage: 'research', caps: ['gpu'] });
    const tGpu2 = ledger.createTask({ item_id: item.id, title: 'GPU 2', role: 'ds', stage: 'research', caps: ['gpu'] });
    const tDev2 = ledger.createTask({ item_id: item.id, title: 'Dev 2', role: 'dev', stage: 'apply' });
    const tQa = ledger.createTask({ item_id: item.id, title: 'QA gate', role: 'qa', stage: 'gate' });
    ledger.close();

    const runner: CommandRunner = {
      async run() {
        return { exitCode: 0, stdout: 'ok\n', stderr: '' };
      }
    };

    // Spawn 1st execution worker (GPU 1) -> succeeds (1/2)
    await runSpawn({ home, role: 'ds', project: 'svc', taskId: tGpu1.id, runner });

    // 2nd GPU task on same gpu-01 (max_jobs: 1) -> blocked by per-node max_jobs
    await expect(
      runSpawn({ home, role: 'ds', project: 'svc', taskId: tGpu2.id, runner })
    ).rejects.toThrow(/max_jobs/);

    // Spawn 2nd execution worker (Dev 1 on local) -> succeeds (2/2)
    await runSpawn({ home, role: 'dev', project: 'svc', taskId: tDev1.id, runner });

    // 3rd execution worker (Dev 2) -> blocked by global max_workers (2/2)
    await expect(
      runSpawn({ home, role: 'dev', project: 'svc', taskId: tDev2.id, runner })
    ).rejects.toThrow(/max_workers/);

    // QA worker STILL succeeds even when max_workers is full (no deadlock!)
    const qaSpawned = await runSpawn({
      home,
      role: 'qa',
      project: 'svc',
      taskId: tQa.id,
      runner
    });
    expect(qaSpawned.role).toBe('qa');
  });
});
