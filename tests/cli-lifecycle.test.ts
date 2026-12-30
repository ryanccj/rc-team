import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runInit } from '../src/commands/init.js';
import { addNode, listNodes } from '../src/commands/node.js';
import { addProject, listProjects } from '../src/commands/project.js';
import { runDown, runSpawn, runStatus, runUp } from '../src/commands/runtime.js';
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
    expect(initRes.created.length).toBeGreaterThanOrEqual(11);
    const paths = getTeamPaths(home);
    expect(await fs.readFile(paths.agentsMd, 'utf8')).toContain('hc get --json');
    expect((await fs.lstat(paths.claudeMd)).isSymbolicLink()).toBe(true);
    expect((await fs.lstat(paths.copilotInstructions)).isSymbolicLink()).toBe(true);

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

    // Mocked Herdr CLI (herdr-app unavailable -> headless/TUI graceful fallback)
    const calls: string[][] = [];
    const runner: CommandRunner = {
      async run(file, args) {
        calls.push([file, ...args]);
        if (file === 'herdr-app') {
          return { exitCode: 127, stdout: '', stderr: 'not found' };
        }
        if (args[0] === 'ls') {
          return {
            exitCode: 0,
            stdout: JSON.stringify({ terminals: [] }),
            stderr: ''
          };
        }
        if (args[0] === 'get') {
          return {
            exitCode: 0,
            stdout: JSON.stringify({
              address: 't1',
              state: 'live',
              status: args[1] === 'tm' ? 'blocked' : 'idle'
            }),
            stderr: ''
          };
        }
        return { exitCode: 0, stdout: 't9\n', stderr: '' };
      }
    };

    // Default `runUp` skips eager greeting (lazy bootstrap via AGENTS.md)
    const upLazy = await runUp({ home, pmAgent: 'claude', runner });
    expect(upLazy.panes.find((p) => p.role === 'pm')?.greeting).toBe('skipped');
    expect(upLazy.panes.find((p) => p.role === 'tm')?.greeting).toBe('skipped');

    // Explicit opt-in `greet: true` sends bootstrap prompt on idle and skips cleanly on blocked
    const up = await runUp({
      home,
      pmAgent: 'claude',
      restart: true,
      greet: true,
      greetTimeoutMs: 50,
      runner
    });
    expect(up.panes.find((p) => p.role === 'pm')?.agent).toBe('claude');
    expect(up.panes.find((p) => p.role === 'pm')?.greeting).toBe('sent');
    expect(up.panes.find((p) => p.role === 'tm')?.agent).toBe('copilot');
    expect(up.panes.find((p) => p.role === 'tm')?.greeting).toBe('blocked');
    expect(
      calls.some(
        (c) =>
          c[0] === 'hc' &&
          c[1] === 'send' &&
          c[2] === 'pm' &&
          c[3]?.includes('[PM]')
      )
    ).toBe(true);

    const spawned = await runSpawn({
      home,
      role: 'ds',
      project: 'demo-app',
      taskId: task.id,
      agent: 'agy',
      greetTimeoutMs: 50,
      runner
    });
    expect(spawned.node).toBe('gpu-01');
    expect(spawned.agent).toBe('agy');
    expect(spawned.kickoffSent).toBe(true);
    expect(await fs.readFile(spawned.briefPath, 'utf8')).toContain(
      'Profile GPU kernel'
    );
    expect(
      calls.some(
        (c) =>
          c[0] === 'hc' &&
          c[1] === 'run' &&
          c.includes('--no-parent') &&
          c.includes('--no-notify') &&
          c.includes('--on') &&
          c.includes('jupyter-gpu-node') &&
          c.includes('agy')
      )
    ).toBe(true);

    // Down stops and removes via hc kill + hc rm
    const downRunner: CommandRunner = {
      async run(file, args) {
        calls.push([file, ...args]);
        if (args[0] === 'ls' && !args.includes('--all')) {
          return {
            exitCode: 0,
            stdout: JSON.stringify({
              terminals: [{ address: 't1', name: 'tm', state: 'live', status: 'idle' }]
            }),
            stderr: ''
          };
        }
        return { exitCode: 0, stdout: JSON.stringify({ terminals: [] }), stderr: '' };
      }
    };
    const down = await runDown({ home, roles: ['tm'], runner: downRunner });
    expect(down.stopped).toEqual(['tm']);
    expect(calls.some((c) => c[0] === 'hc' && c[1] === 'rm' && c[2] === 't1')).toBe(true);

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
      async run(_file, args) {
        if (args[0] === 'get') {
          return {
            exitCode: 0,
            stdout: JSON.stringify({ address: 't1', state: 'live', status: 'idle' }),
            stderr: ''
          };
        }
        return { exitCode: 0, stdout: 'ok\n', stderr: '' };
      }
    };

    // Spawn 1st execution worker (GPU 1) -> succeeds (1/2)
    await runSpawn({ home, role: 'ds', project: 'svc', taskId: tGpu1.id, greet: false, runner });

    // 2nd GPU task on same gpu-01 (max_jobs: 1) -> blocked by per-node max_jobs
    await expect(
      runSpawn({ home, role: 'ds', project: 'svc', taskId: tGpu2.id, greet: false, runner })
    ).rejects.toThrow(/max_jobs/);

    // Spawn 2nd execution worker (Dev 1 on local) -> succeeds (2/2)
    await runSpawn({ home, role: 'dev', project: 'svc', taskId: tDev1.id, greet: false, runner });

    // 3rd execution worker (Dev 2) -> blocked by global max_workers (2/2)
    await expect(
      runSpawn({ home, role: 'dev', project: 'svc', taskId: tDev2.id, greet: false, runner })
    ).rejects.toThrow(/max_workers/);

    // QA worker STILL succeeds even when max_workers is full (no deadlock!)
    const qaSpawned = await runSpawn({
      home,
      role: 'qa',
      project: 'svc',
      taskId: tQa.id,
      greet: false,
      runner
    });
    expect(qaSpawned.role).toBe('qa');
  });

  it('fails fast in runUp when state directory is uninitialized or hc is missing', async () => {
    const missingHome = path.join(
      os.tmpdir(),
      `rc-team-uninit-${Date.now()}-${Math.random().toString(16).slice(2)}`
    );
    let called = false;
    const trackingRunner: CommandRunner = {
      async run() {
        called = true;
        return { exitCode: 0, stdout: '', stderr: '' };
      }
    };

    await expect(
      runUp({ home: missingHome, runner: trackingRunner })
    ).rejects.toThrow(/rct init/);
    expect(called).toBe(false);

    const home = await makeTempDir('rc-team-missing-hc-');
    await runInit({ home });
    const missingHcRunner: CommandRunner = {
      async run() {
        return { exitCode: 1, stdout: '', stderr: 'spawn hc ENOENT' };
      }
    };

    await expect(runUp({ home, runner: missingHcRunner })).rejects.toThrow(
      /releases\.herdr\.dev\/core\/install\.sh/
    );
  });

  it('arranges PM and TM via herdr.tab/herdr.title labels for hc-tui and switches tab <-> split in place', async () => {
    const home = await makeTempDir('rc-team-hctui-layout-');
    await runInit({ home });

    const calls: string[][] = [];
    const liveTerminals: Array<{
      address: string;
      name: string;
      agent: string;
      state: string;
      status: string;
    }> = [];

    const runner: CommandRunner = {
      async run(file, args) {
        calls.push([file, ...args]);
        if (file === 'herdr-app') {
          return { exitCode: 127, stdout: '', stderr: 'not found' };
        }
        if (args[0] === '--version') {
          return { exitCode: 0, stdout: 'hc 0.12.0\n', stderr: '' };
        }
        if (args[0] === 'ls') {
          return {
            exitCode: 0,
            stdout: JSON.stringify({ terminals: liveTerminals }),
            stderr: ''
          };
        }
        if (args[0] === 'run') {
          const nameIdx = args.indexOf('--name');
          const name = nameIdx >= 0 ? args[nameIdx + 1]! : 'pane';
          const addr = name === 'pm' ? 't1' : 't2';
          liveTerminals.push({
            address: addr,
            name,
            agent: 'claude',
            state: 'live',
            status: 'idle'
          });
          return { exitCode: 0, stdout: `${addr}\n`, stderr: '' };
        }
        return { exitCode: 0, stdout: 'ok\n', stderr: '' };
      }
    };

    // 1. Fresh launch with layout=tab passes distinct herdr.tab labels on spawn
    const upTab = await runUp({ home, layout: 'tab', runner });
    expect(upTab.arrangedInApp).toBe(false);
    expect(upTab.arrangedViaLabels).toBe(true);
    const pmRun = calls.find((c) => c[0] === 'hc' && c[1] === 'run' && c.includes('pm'));
    const tmRun = calls.find((c) => c[0] === 'hc' && c[1] === 'run' && c.includes('tm'));
    expect(pmRun).toContain('herdr.tab=PM');
    expect(pmRun).toContain('herdr.title=PM');
    expect(tmRun).toContain('herdr.tab=TM');
    expect(tmRun).toContain('herdr.title=TM');
    // No redundant hc label calls needed on fresh spawn
    expect(calls.some((c) => c[0] === 'hc' && c[1] === 'label')).toBe(false);

    // 2. Live switch to layout=split updates both panes via hc label without restarting
    calls.length = 0;
    const upSplit = await runUp({ home, layout: 'split', runner });
    expect(upSplit.panes.every((p) => p.action === 'reused')).toBe(true);
    expect(upSplit.arrangedViaLabels).toBe(true);
    expect(calls).toContainEqual([
      'hc',
      'label',
      't1',
      'herdr.tab=PM | TM',
      'herdr.title=PM'
    ]);
    expect(calls).toContainEqual([
      'hc',
      'label',
      't2',
      'herdr.tab=PM | TM',
      'herdr.title=TM'
    ]);

    // 3. Live switch back to layout=tab separates tabs again via hc label
    calls.length = 0;
    const upTabAgain = await runUp({ home, layout: 'tab', runner });
    expect(upTabAgain.panes.every((p) => p.action === 'reused')).toBe(true);
    expect(calls).toContainEqual([
      'hc',
      'label',
      't1',
      'herdr.tab=PM',
      'herdr.title=PM'
    ]);
    expect(calls).toContainEqual([
      'hc',
      'label',
      't2',
      'herdr.tab=TM',
      'herdr.title=TM'
    ]);

    // 4. Headless skips label arrangement
    calls.length = 0;
    const upHeadless = await runUp({ home, layout: 'headless', runner });
    expect(upHeadless.arrangedViaLabels).toBe(false);
    expect(calls.some((c) => c[0] === 'hc' && c[1] === 'label')).toBe(false);
  });
});
