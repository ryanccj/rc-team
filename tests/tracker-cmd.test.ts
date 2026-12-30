import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runInit } from '../src/commands/init.js';
import { addProject } from '../src/commands/project.js';
import {
  runTrackerComment,
  runTrackerImport,
  runTrackerList,
  runTrackerSync
} from '../src/commands/tracker.js';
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

describe('rct tracker CLI commands with gates.yaml enforcement', () => {
  it('lists, imports, enforces comment ask gate, and syncs status via GitHub adapter', async () => {
    const home = await makeTempDir('rc-team-tracker-');
    const repo = await makeTempDir('rc-team-tracker-repo-');
    await runInit({ home });
    await addProject({
      home,
      projectPath: repo,
      name: 'demo',
      tracker: 'github',
      trackerRef: 'ryanccj/demo'
    });

    const ghCalls: string[][] = [];
    const runner: CommandRunner = {
      async run(_file, args) {
        ghCalls.push(args);
        if (args[1] === 'list') {
          return {
            exitCode: 0,
            stdout: JSON.stringify([
              { number: 42, title: 'Add batching', state: 'OPEN', body: 'AC: p95 < 200ms' }
            ]),
            stderr: ''
          };
        }
        if (args[1] === 'view') {
          return {
            exitCode: 0,
            stdout: JSON.stringify({
              number: 42,
              title: 'Add batching',
              state: 'OPEN',
              body: 'AC: p95 < 200ms'
            }),
            stderr: ''
          };
        }
        return { exitCode: 0, stdout: 'ok\n', stderr: '' };
      }
    };

    const list = await runTrackerList({ home, project: 'demo', runner });
    expect(list[0]?.ref).toBe('#42');

    const imported = await runTrackerImport({
      home,
      project: 'demo',
      ref: '#42',
      runner
    });
    expect(imported.created).toBe(true);
    expect(imported.item.ref).toBe('#42');
    expect(imported.item.status).toBe('todo');

    // Re-importing same ref updates instead of duplicating
    const reimported = await runTrackerImport({
      home,
      project: 'demo',
      ref: '#42',
      runner
    });
    expect(reimported.created).toBe(false);
    expect(reimported.item.id).toBe(imported.item.id);

    // Comment is gated as "ask" by default gates.yaml
    const blockedComment = await runTrackerComment({
      home,
      itemId: imported.item.id,
      body: 'Ready for QA',
      runner
    });
    expect(blockedComment.sent).toBe(false);
    expect(blockedComment.gate.decision).toBe('ask');

    const approvedComment = await runTrackerComment({
      home,
      itemId: imported.item.id,
      body: 'Ready for QA',
      approved: true,
      runner
    });
    expect(approvedComment.sent).toBe(true);

    // Sync is "allow" by default
    const synced = await runTrackerSync({
      home,
      itemId: imported.item.id,
      runner
    });
    expect(synced.synced).toBe(true);
    expect(ghCalls.some((c) => c[1] === 'comment')).toBe(true);
  });
});
