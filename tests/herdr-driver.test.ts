import { describe, expect, it } from 'vitest';
import { NodesConfigSchema } from '../src/core/config-schema.js';
import type {
  CommandRunner,
  RunCommandOptions,
  RunCommandResult
} from '../src/drivers/command-runner.js';
import {
  HerdrDriver,
  PaneNotIdleError,
  selectNode
} from '../src/drivers/herdr.js';

interface RecordedCall {
  file: string;
  args: string[];
  options?: RunCommandOptions;
}

class FakeRunner implements CommandRunner {
  readonly calls: RecordedCall[] = [];
  private readonly responder: (file: string, args: string[]) => RunCommandResult;

  constructor(responder: (file: string, args: string[]) => RunCommandResult) {
    this.responder = responder;
  }

  async run(
    file: string,
    args: string[],
    options?: RunCommandOptions
  ): Promise<RunCommandResult> {
    this.calls.push({ file, args, options });
    return this.responder(file, args);
  }
}

describe('HerdrDriver & capability node routing', () => {
  it('routes local vs remote SSH spawns via hc --on <host>', async () => {
    const runner = new FakeRunner(() => ({ exitCode: 0, stdout: 't1\n', stderr: '' }));
    const driver = new HerdrDriver({ bin: 'hc', runner });

    const nodes = NodesConfigSchema.parse({
      nodes: {
        local: { transport: 'local', caps: ['cpu', 'git'], herdr: 'hc' },
        'gpu-01': {
          transport: 'ssh',
          host: 'jupyter-gpu-node',
          caps: ['gpu', 'cuda'],
          herdr: 'hc'
        }
      }
    });

    const gpuNode = selectNode(nodes, ['gpu']);
    expect(gpuNode.name).toBe('gpu-01');

    await driver.spawnPane({
      name: 'ds-t-002',
      command: 'claude',
      args: [],
      cwd: '/workspace/ml',
      node: gpuNode
    });

    expect(runner.calls[0]?.file).toBe('hc');
    expect(runner.calls[0]?.args).toEqual([
      'run',
      '--bg',
      '--no-parent',
      '--no-notify',
      '--outlive-parent',
      '--name',
      'ds-t-002',
      '--on',
      'jupyter-gpu-node',
      '--cwd',
      '/workspace/ml',
      'claude'
    ]);
  });

  it('refuses to send prompt when target pane is working or blocked', async () => {
    const runner = new FakeRunner((_file, args) => {
      if (args[0] === 'get' && args[1] === 'tm') {
        return { exitCode: 0, stdout: 'status: blocked\n', stderr: '' };
      }
      if (args[0] === 'get' && args[1] === 'pm') {
        return { exitCode: 0, stdout: 'status: idle\n', stderr: '' };
      }
      return { exitCode: 0, stdout: '', stderr: '' };
    });

    const driver = new HerdrDriver({ bin: 'hc', runner });

    await expect(driver.sendPrompt('tm', 'hello')).rejects.toBeInstanceOf(
      PaneNotIdleError
    );

    await driver.sendPrompt('pm', 'Ready: WI-001');
    const sendCall = runner.calls.find((c) => c.args[0] === 'send');
    expect(sendCall?.args).toEqual(['send', 'pm', 'Ready: WI-001']);
  });

  it('parses structured JSON output from hc ls --json and hc get --json', async () => {
    const runner = new FakeRunner((_file, args) => {
      if (args[0] === 'ls') {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            hidden_finished: 0,
            terminals: [
              {
                address: 't1',
                name: 'pm',
                agent: 'claude',
                cwd: '/Users/demo/.team',
                state: 'live',
                status: 'idle'
              },
              {
                address: 't2',
                name: 'tm',
                agent: 'agy',
                cwd: '/Users/demo/.team',
                state: 'live',
                status: 'working'
              }
            ]
          }),
          stderr: ''
        };
      }
      if (args[0] === 'get' && args[1] === 'pm') {
        return {
          exitCode: 0,
          stdout: JSON.stringify({ address: 't1', state: 'live', status: 'idle' }),
          stderr: ''
        };
      }
      return { exitCode: 0, stdout: '', stderr: '' };
    });

    const driver = new HerdrDriver({ bin: 'hc', runner });
    const panes = await driver.listPanes();
    expect(panes).toHaveLength(2);
    expect(panes[0]?.name).toBe('pm');
    expect(panes[0]?.state).toBe('idle');
    expect(panes[1]?.name).toBe('tm');
    expect(panes[1]?.state).toBe('working');
    expect(await driver.getStatus('pm')).toBe('idle');
  });

  it('prunes finished zombie panes without touching live ones', async () => {
    const runner = new FakeRunner((_file, args) => {
      if (args[0] === 'ls' && args.includes('--all')) {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            terminals: [
              { address: 't1', name: 'pm', state: 'finished', exit_code: 0 },
              { address: 't2', name: 'pm', state: 'live', status: 'idle' },
              { address: 't3', name: 'tm', state: 'finished', exit_code: 129 }
            ]
          }),
          stderr: ''
        };
      }
      return { exitCode: 0, stdout: '', stderr: '' };
    });

    const driver = new HerdrDriver({ bin: 'hc', runner });
    const removed = await driver.pruneFinishedPanes(['pm', 'tm']);
    expect(removed).toEqual(['pm(t1)', 'tm(t3)']);
    expect(
      runner.calls.filter((c) => c.args[0] === 'rm').map((c) => c.args[1])
    ).toEqual(['t1', 't3']);
  });

  it('does not mistake pane name "tm" for a terminal address and resolves real address from hc ls', async () => {
    const runner = new FakeRunner((_file, args) => {
      if (args[0] === 'run') {
        return { exitCode: 0, stdout: 'started tm terminal\n', stderr: '' };
      }
      if (args[0] === 'ls') {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            terminals: [
              { address: 't1s', name: 'tm', agent: 'agy', state: 'live', status: 'idle' }
            ]
          }),
          stderr: ''
        };
      }
      return { exitCode: 0, stdout: '', stderr: '' };
    });

    const driver = new HerdrDriver({ bin: 'hc', runner });
    const res = await driver.spawnPane({
      name: 'tm',
      command: 'agy',
      cwd: '/tmp/.team'
    });
    expect(res.address).toBe('t1s');
  });

  it('reports actionable install hints when herdr-core binary is missing', async () => {
    const runner = new FakeRunner(() => ({
      exitCode: 1,
      stdout: '',
      stderr: 'spawn hc ENOENT'
    }));
    const driver = new HerdrDriver({ bin: 'hc', runner });

    const status = await driver.checkAvailability();
    expect(status.available).toBe(false);
    expect(status.detail).toContain('ENOENT');

    await expect(driver.assertAvailable()).rejects.toThrow(
      /releases\.herdr\.dev\/core\/install\.sh/
    );
    await expect(driver.assertAvailable()).rejects.toThrow(/hc-tui/);
  });

  it('never leaves an empty error reason when spawnPane fails silently', async () => {
    const runner = new FakeRunner(() => ({
      exitCode: 127,
      stdout: '',
      stderr: ''
    }));
    const driver = new HerdrDriver({ bin: 'hc', runner });

    await expect(
      driver.spawnPane({ name: 'pm', command: 'claude', cwd: '/tmp/.team' })
    ).rejects.toThrow(/command exited with code 127/);
  });

  it('passes --label flags on spawnPane and sets labels via hc label', async () => {
    const runner = new FakeRunner(() => ({ exitCode: 0, stdout: 't5\n', stderr: '' }));
    const driver = new HerdrDriver({ bin: 'hc', runner });

    await driver.spawnPane({
      name: 'pm',
      command: 'claude',
      cwd: '/tmp/.team',
      labels: { 'herdr.tab': 'PM', 'herdr.title': 'PM' }
    });
    expect(runner.calls[0]?.args).toEqual([
      'run',
      '--bg',
      '--no-parent',
      '--no-notify',
      '--outlive-parent',
      '--name',
      'pm',
      '--cwd',
      '/tmp/.team',
      '--label',
      'herdr.tab=PM',
      '--label',
      'herdr.title=PM',
      'claude'
    ]);

    await driver.setLabels('t5', { 'herdr.tab': 'PM | TM', 'herdr.title': 'PM' });
    expect(runner.calls[1]?.args).toEqual([
      'label',
      't5',
      'herdr.tab=PM | TM',
      'herdr.title=PM'
    ]);
  });
});
