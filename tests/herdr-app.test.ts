import { describe, expect, it } from 'vitest';
import type {
  CommandRunner,
  RunCommandResult
} from '../src/drivers/command-runner.js';
import { HerdrAppDriver } from '../src/drivers/herdr-app.js';

describe('HerdrAppDriver desktop layout & TUI fallback', () => {
  it('returns false cleanly when herdr-app is unavailable (TUI fallback)', async () => {
    const runner: CommandRunner = {
      async run(): Promise<RunCommandResult> {
        return { exitCode: 127, stdout: '', stderr: 'not found' };
      }
    };
    const app = new HerdrAppDriver({ runner });
    expect(
      await app.arrangeRolePanes({ pmAddr: 't1', tmAddr: 't2', layout: 'tab' })
    ).toBe(false);
  });

  it('switches live PM and TM from separate tabs into side-by-side split in place', async () => {
    const calls: string[][] = [];
    let splitDone = false;

    const runner: CommandRunner = {
      async run(_file, args): Promise<RunCommandResult> {
        calls.push(args);
        if (args[0] === 'ls') {
          const spaces = splitDone
            ? [
                {
                  id: 'sp1',
                  name: '.team',
                  tabs: [
                    {
                      id: 'tb1',
                      name: 'PM',
                      terminals: [
                        { terminal: 't1', pane: 'p1' },
                        { terminal: 't2', pane: 'p2' }
                      ]
                    }
                  ]
                }
              ]
            : [
                {
                  id: 'sp1',
                  name: '.team',
                  tabs: [
                    {
                      id: 'tb1',
                      name: 'PM',
                      terminals: [{ terminal: 't1', pane: 'p1' }]
                    },
                    {
                      id: 'tb2',
                      name: 'TM',
                      terminals: [{ terminal: 't2', pane: 'p2' }]
                    }
                  ]
                }
              ];
          return { exitCode: 0, stdout: JSON.stringify({ spaces }), stderr: '' };
        }
        if (args[0] === 'do' && args[1] === 'terminal.keep') {
          splitDone = true;
        }
        return { exitCode: 0, stdout: '{}', stderr: '' };
      }
    };

    const app = new HerdrAppDriver({ runner });
    const arranged = await app.arrangeRolePanes({
      pmAddr: 't1',
      tmAddr: 't2',
      layout: 'split'
    });

    expect(arranged).toBe(true);
    expect(calls).toContainEqual(['do', 'terminal.park', '--terminal', 't2']);
    expect(calls).toContainEqual(['do', 'pane.focus', '--terminal', 't1']);
    expect(calls).toContainEqual([
      'do',
      'terminal.keep',
      '--terminal',
      't2',
      '--place',
      'right'
    ]);
    expect(calls).toContainEqual(['do', 'pane.rename', '--pane', 'p1', '--name', 'PM']);
    expect(calls).toContainEqual(['do', 'pane.rename', '--pane', 'p2', '--name', 'TM']);
  });

  it('retries terminal.keep when herdr-app has not synced a newly spawned terminal yet', async () => {
    let keepAttempts = 0;
    const kept = new Set<string>();
    const renamedTabs: Array<{ id: string; name: string }> = [];

    const runner: CommandRunner = {
      async run(_file, args): Promise<RunCommandResult> {
        if (args[0] === 'ls') {
          const tabs = Array.from(kept).map((addr) => ({
            id: `tb-${addr}`,
            name: addr,
            terminals: [{ terminal: addr, pane: `p-${addr}` }]
          }));
          return {
            exitCode: 0,
            stdout: JSON.stringify({
              spaces: [{ id: 'sp1', name: '.team', tabs }]
            }),
            stderr: ''
          };
        }
        if (args[0] === 'do' && args[1] === 'terminal.keep') {
          const term = args[3]!;
          if (term === 't1' && keepAttempts < 2) {
            keepAttempts += 1;
            return { exitCode: 1, stdout: '', stderr: 'unknown terminal t1' };
          }
          kept.add(term);
          return { exitCode: 0, stdout: '{"pending":true}', stderr: '' };
        }
        if (args[0] === 'do' && args[1] === 'tab.rename') {
          renamedTabs.push({ id: args[3]!, name: args[5]! });
          return { exitCode: 0, stdout: '{"ok":true}', stderr: '' };
        }
        return { exitCode: 0, stdout: '{"ok":true}', stderr: '' };
      }
    };

    const app = new HerdrAppDriver({ runner });
    const arranged = await app.arrangeRolePanes({
      pmAddr: 't1',
      tmAddr: 't2',
      layout: 'tab'
    });

    expect(arranged).toBe(true);
    expect(keepAttempts).toBe(2);
    expect(kept.has('t1')).toBe(true);
    expect(kept.has('t2')).toBe(true);
    expect(renamedTabs).toContainEqual({ id: 'tb-t1', name: 'PM' });
    expect(renamedTabs).toContainEqual({ id: 'tb-t2', name: 'TM' });
  });
});
