import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { TeamLedger } from '../src/core/ledger.js';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rc-team-ledger-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('TeamLedger dual-layer state machine & task DAG', () => {
  it('keeps PM status and TM stage independent with one-way projection hints', async () => {
    const dir = await makeTempDir();
    const ledger = new TeamLedger(
      path.join(dir, 'ledger.db'),
      path.join(dir, 'ledger.jsonl')
    );

    const item = ledger.createItem({
      project: 'api-svc',
      title: 'Batch inference queue',
      ref: 'PROJ-123',
      group: 'Q1-Perf',
      status: 'todo',
      priority: 'high',
      ac: 'p95 < 200ms'
    });

    expect(item.id).toBe('WI-001');
    expect(item.status).toBe('todo');
    expect(item.stage).toBe('none');

    // TM enters plan -> emits projection hint to move PM status to in_progress, without mutating PM status
    const planRes = ledger.setItemStage(item.id, 'plan', {
      change_id: 'feat-123-batch'
    });
    expect(planRes.item.stage).toBe('plan');
    expect(planRes.item.status).toBe('todo');
    expect(planRes.hints.some((h) => h.suggestStatus === 'in_progress')).toBe(true);

    // PM updates status to in_progress -> TM stage stays untouched
    const pmUpdated = ledger.setItemStatus(item.id, 'in_progress');
    expect(pmUpdated.status).toBe('in_progress');
    expect(pmUpdated.stage).toBe('plan');

    // TM archives -> emits verification hint for PM done
    const archRes = ledger.setItemStage(item.id, 'archive');
    expect(archRes.hints.some((h) => h.suggestStatus === 'done' && h.verifyAc)).toBe(
      true
    );

    const jsonl = await fs.readFile(path.join(dir, 'ledger.jsonl'), 'utf8');
    expect(jsonl).toContain('"PROJ-123"');
    ledger.close();
  });

  it('enforces DAG dependencies, atomic claims, unblocking on close, and prime context', async () => {
    const dir = await makeTempDir();
    const ledger = new TeamLedger(
      path.join(dir, 'ledger.db'),
      path.join(dir, 'ledger.jsonl')
    );

    const item = ledger.createItem({
      project: 'ml-pipe',
      title: 'Tune tokenizer batching',
      status: 'todo'
    });

    const t1 = ledger.createTask({
      item_id: item.id,
      title: 'Prepare dataset loader',
      role: 'dev',
      stage: 'apply'
    });
    const t2 = ledger.createTask({
      item_id: item.id,
      title: 'Run GPU benchmark',
      role: 'ds',
      stage: 'research',
      caps: ['gpu', 'cuda'],
      blocked_by: [t1.id]
    });

    expect(ledger.listReadyTasks().map((t) => t.id)).toEqual([t1.id]);

    // Blocked task cannot be claimed
    const blockedClaim = ledger.claimTask(t2.id);
    expect(blockedClaim.claimed).toBe(false);

    // First claim succeeds, second claim fails atomically
    expect(ledger.claimTask(t1.id, { node: 'local', pane: 'dev-t-001' }).claimed).toBe(
      true
    );
    expect(ledger.claimTask(t1.id).claimed).toBe(false);

    // Closing t1 unblocks t2
    const closed = ledger.closeTask(t1.id, { result: 'Loader merged' });
    expect(closed.unblocked).toEqual([t2.id]);
    expect(ledger.listReadyTasks().map((t) => t.id)).toEqual([t2.id]);

    ledger.remember('Always run smoke test before full GPU epoch', {
      scope: 'project:ml-pipe',
      kind: 'lesson'
    });
    const prime = ledger.buildPrimeContext({ role: 'tm', project: 'ml-pipe' });
    expect(prime).toContain('Tune tokenizer batching');
    expect(prime).toContain('Run GPU benchmark');
    expect(prime).toContain('Always run smoke test');
    ledger.close();
  });
});
