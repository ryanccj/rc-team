import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  ITEM_STAGES,
  ITEM_STATUSES,
  PRIORITIES,
  TASK_STAGES,
  TASK_STATUSES,
  WORKER_ROLES,
  type ItemStage,
  type ItemStatus,
  type Priority,
  type RoleName,
  type TaskStage,
  type TaskStatus,
  type WorkerRole
} from './config-schema.js';

export interface WorkItem {
  id: string;
  project: string;
  title: string;
  ref: string | null;
  group: string | null;
  change_id: string | null;
  status: ItemStatus;
  stage: ItemStage;
  priority: Priority;
  ac: string;
  reason: string | null;
  created_at: string;
  updated_at: string;
}

export interface ExecutionTask {
  id: string;
  item_id: string;
  title: string;
  role: WorkerRole;
  stage: TaskStage;
  caps: string[];
  node: string | null;
  pane: string | null;
  worktree: string | null;
  status: TaskStatus;
  blocked_by: string[];
  result: string | null;
  created_at: string;
  updated_at: string;
}

export interface MemoryEntry {
  id: number;
  scope: string;
  kind: 'decision' | 'preference' | 'lesson';
  content: string;
  created_at: string;
}

export interface ProjectionHint {
  suggestStatus?: ItemStatus;
  verifyAc?: boolean;
  message: string;
}

export interface CreateItemInput {
  project: string;
  title: string;
  ref?: string;
  group?: string;
  change_id?: string;
  status?: ItemStatus;
  priority?: Priority;
  ac?: string;
}

export interface CreateTaskInput {
  item_id: string;
  title: string;
  role: WorkerRole;
  stage: TaskStage;
  caps?: string[];
  node?: string;
  blocked_by?: string[];
}

export interface ListItemsFilter {
  project?: string;
  status?: ItemStatus;
  stage?: ItemStage;
}

export interface ListTasksFilter {
  item_id?: string;
  status?: TaskStatus;
  role?: WorkerRole;
}

function nowIso(): string {
  return new Date().toISOString();
}

function parseJsonArray(raw: unknown): string[] {
  if (typeof raw !== 'string' || raw.trim().length === 0) return [];
  const parsed = JSON.parse(raw) as unknown;
  return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
}

function mapItemRow(row: Record<string, unknown>): WorkItem {
  return {
    id: String(row['id']),
    project: String(row['project']),
    title: String(row['title']),
    ref: row['ref'] == null ? null : String(row['ref']),
    group: row['group'] == null ? null : String(row['group']),
    change_id: row['change_id'] == null ? null : String(row['change_id']),
    status: String(row['status']) as ItemStatus,
    stage: String(row['stage']) as ItemStage,
    priority: String(row['priority']) as Priority,
    ac: String(row['ac'] ?? ''),
    reason: row['reason'] == null ? null : String(row['reason']),
    created_at: String(row['created_at']),
    updated_at: String(row['updated_at'])
  };
}

function mapTaskRow(row: Record<string, unknown>): ExecutionTask {
  return {
    id: String(row['id']),
    item_id: String(row['item_id']),
    title: String(row['title']),
    role: String(row['role']) as WorkerRole,
    stage: String(row['stage']) as TaskStage,
    caps: parseJsonArray(row['caps']),
    node: row['node'] == null ? null : String(row['node']),
    pane: row['pane'] == null ? null : String(row['pane']),
    worktree: row['worktree'] == null ? null : String(row['worktree']),
    status: String(row['status']) as TaskStatus,
    blocked_by: parseJsonArray(row['blocked_by']),
    result: row['result'] == null ? null : String(row['result']),
    created_at: String(row['created_at']),
    updated_at: String(row['updated_at'])
  };
}

function mapMemoryRow(row: Record<string, unknown>): MemoryEntry {
  return {
    id: Number(row['id']),
    scope: String(row['scope']),
    kind: String(row['kind']) as MemoryEntry['kind'],
    content: String(row['content']),
    created_at: String(row['created_at'])
  };
}

export class TeamLedger {
  private readonly db: DatabaseSync;
  private readonly jsonlPath: string;

  constructor(dbPath: string, jsonlPath?: string) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.jsonlPath = jsonlPath ?? path.join(path.dirname(dbPath), 'ledger.jsonl');
    this.migrate();
  }

  private migrate(): void {
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS counters (
        name TEXT PRIMARY KEY,
        seq INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS items (
        id TEXT PRIMARY KEY,
        project TEXT NOT NULL,
        title TEXT NOT NULL,
        ref TEXT,
        "group" TEXT,
        change_id TEXT,
        status TEXT NOT NULL DEFAULT 'backlog',
        stage TEXT NOT NULL DEFAULT 'none',
        priority TEXT NOT NULL DEFAULT 'medium',
        ac TEXT NOT NULL DEFAULT '',
        reason TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        role TEXT NOT NULL,
        stage TEXT NOT NULL,
        caps TEXT NOT NULL DEFAULT '[]',
        node TEXT,
        pane TEXT,
        worktree TEXT,
        status TEXT NOT NULL DEFAULT 'pending',
        blocked_by TEXT NOT NULL DEFAULT '[]',
        result TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS memories (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        scope TEXT NOT NULL DEFAULT 'global',
        kind TEXT NOT NULL DEFAULT 'lesson',
        content TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);
  }

  close(): void {
    this.db.close();
  }

  private nextId(prefix: 'WI' | 'T'): string {
    const existing = this.db
      .prepare('SELECT seq FROM counters WHERE name = ?')
      .get(prefix) as Record<string, unknown> | undefined;
    const nextSeq = existing ? Number(existing['seq']) + 1 : 1;
    if (existing) {
      this.db
        .prepare('UPDATE counters SET seq = ? WHERE name = ?')
        .run(nextSeq, prefix);
    } else {
      this.db
        .prepare('INSERT INTO counters (name, seq) VALUES (?, ?)')
        .run(prefix, nextSeq);
    }
    return `${prefix}-${String(nextSeq).padStart(3, '0')}`;
  }

  createItem(input: CreateItemInput): WorkItem {
    const status = input.status ?? 'backlog';
    const priority = input.priority ?? 'medium';
    if (!(ITEM_STATUSES as readonly string[]).includes(status)) {
      throw new Error(`Invalid item status: ${status}`);
    }
    if (!(PRIORITIES as readonly string[]).includes(priority)) {
      throw new Error(`Invalid priority: ${priority}`);
    }
    const id = this.nextId('WI');
    const ts = nowIso();
    this.db
      .prepare(
        `INSERT INTO items
         (id, project, title, ref, "group", change_id, status, stage, priority, ac, reason, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'none', ?, ?, NULL, ?, ?)`
      )
      .run(
        id,
        input.project,
        input.title,
        input.ref ?? null,
        input.group ?? null,
        input.change_id ?? null,
        status,
        priority,
        input.ac ?? '',
        ts,
        ts
      );
    this.exportJsonl();
    return this.getItem(id)!;
  }

  getItem(id: string): WorkItem | null {
    const row = this.db.prepare('SELECT * FROM items WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? mapItemRow(row) : null;
  }

  listItems(filter: ListItemsFilter = {}): WorkItem[] {
    const clauses: string[] = [];
    const params: string[] = [];
    if (filter.project) {
      clauses.push('project = ?');
      params.push(filter.project);
    }
    if (filter.status) {
      clauses.push('status = ?');
      params.push(filter.status);
    }
    if (filter.stage) {
      clauses.push('stage = ?');
      params.push(filter.stage);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db
      .prepare(`SELECT * FROM items ${where} ORDER BY id ASC`)
      .all(...params) as Record<string, unknown>[];
    return rows.map(mapItemRow);
  }

  /**
   * PM-owned mutation: updates delivery status (and optional priority/ac/reason).
   * Never mutates TM's engineering `stage`.
   */
  setItemStatus(
    id: string,
    status: ItemStatus,
    extra: { priority?: Priority; ac?: string; reason?: string | null } = {}
  ): WorkItem {
    if (!(ITEM_STATUSES as readonly string[]).includes(status)) {
      throw new Error(`Invalid item status: ${status}`);
    }
    const current = this.getItem(id);
    if (!current) {
      throw new Error(`Work item "${id}" not found.`);
    }
    const ts = nowIso();
    const nextPriority = extra.priority ?? current.priority;
    const nextAc = extra.ac ?? current.ac;
    const nextReason =
      extra.reason !== undefined
        ? extra.reason
        : status === 'blocked'
          ? current.reason
          : null;

    this.db
      .prepare(
        `UPDATE items
         SET status = ?, priority = ?, ac = ?, reason = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(status, nextPriority, nextAc, nextReason, ts, id);
    this.exportJsonl();
    return this.getItem(id)!;
  }

  /**
   * TM-owned mutation: updates engineering stage (and optional change_id/reason).
   * Never mutates PM's `status` directly; returns one-way projection hints instead.
   */
  setItemStage(
    id: string,
    stage: ItemStage,
    extra: { change_id?: string; reason?: string | null } = {}
  ): { item: WorkItem; hints: ProjectionHint[] } {
    if (!(ITEM_STAGES as readonly string[]).includes(stage)) {
      throw new Error(`Invalid item stage: ${stage}`);
    }
    const current = this.getItem(id);
    if (!current) {
      throw new Error(`Work item "${id}" not found.`);
    }
    const ts = nowIso();
    const nextChangeId = extra.change_id ?? current.change_id;
    const nextReason = extra.reason !== undefined ? extra.reason : current.reason;

    this.db
      .prepare(
        `UPDATE items
         SET stage = ?, change_id = ?, reason = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(stage, nextChangeId, nextReason, ts, id);

    const updated = this.getItem(id)!;
    const hints: ProjectionHint[] = [];

    if (
      (stage === 'explore' || stage === 'plan' || stage === 'apply') &&
      (updated.status === 'todo' || updated.status === 'backlog')
    ) {
      hints.push({
        suggestStatus: 'in_progress',
        message: `TM entered "${stage}" on ${id}; notify PM to move status to "in_progress".`
      });
    }
    if (extra.reason && extra.reason.trim().length > 0 && updated.status !== 'blocked') {
      hints.push({
        suggestStatus: 'blocked',
        message: `TM reported blocker on ${id}: ${extra.reason}`
      });
    }
    if (stage === 'archive' && updated.status !== 'done') {
      hints.push({
        suggestStatus: 'done',
        verifyAc: true,
        message: `TM archived ${id}; notify PM to verify AC and move status to "done".`
      });
    }

    this.exportJsonl();
    return { item: updated, hints };
  }

  createTask(input: CreateTaskInput): ExecutionTask {
    const parent = this.getItem(input.item_id);
    if (!parent) {
      throw new Error(`Work item "${input.item_id}" not found.`);
    }
    if (!(WORKER_ROLES as readonly string[]).includes(input.role)) {
      throw new Error(`Invalid worker role: ${input.role}`);
    }
    if (!(TASK_STAGES as readonly string[]).includes(input.stage)) {
      throw new Error(`Invalid task stage: ${input.stage}`);
    }
    const blockedBy = input.blocked_by ?? [];
    for (const depId of blockedBy) {
      if (!this.getTask(depId)) {
        throw new Error(`Dependency task "${depId}" not found.`);
      }
    }

    const id = this.nextId('T');
    const ts = nowIso();
    this.db
      .prepare(
        `INSERT INTO tasks
         (id, item_id, title, role, stage, caps, node, pane, worktree, status, blocked_by, result, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, 'pending', ?, NULL, ?, ?)`
      )
      .run(
        id,
        input.item_id,
        input.title,
        input.role,
        input.stage,
        JSON.stringify(input.caps ?? []),
        input.node ?? null,
        JSON.stringify(blockedBy),
        ts,
        ts
      );
    this.exportJsonl();
    return this.getTask(id)!;
  }

  getTask(id: string): ExecutionTask | null {
    const row = this.db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? mapTaskRow(row) : null;
  }

  listTasks(filter: ListTasksFilter = {}): ExecutionTask[] {
    const clauses: string[] = [];
    const params: string[] = [];
    if (filter.item_id) {
      clauses.push('item_id = ?');
      params.push(filter.item_id);
    }
    if (filter.status) {
      clauses.push('status = ?');
      params.push(filter.status);
    }
    if (filter.role) {
      clauses.push('role = ?');
      params.push(filter.role);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db
      .prepare(`SELECT * FROM tasks ${where} ORDER BY id ASC`)
      .all(...params) as Record<string, unknown>[];
    return rows.map(mapTaskRow);
  }

  listReadyTasks(filter: { item_id?: string; role?: WorkerRole } = {}): ExecutionTask[] {
    const all = this.listTasks();
    const doneIds = new Set(
      all.filter((t) => t.status === 'done').map((t) => t.id)
    );
    return all.filter((task) => {
      if (task.status !== 'pending') return false;
      if (filter.item_id && task.item_id !== filter.item_id) return false;
      if (filter.role && task.role !== filter.role) return false;
      return task.blocked_by.every((depId) => doneIds.has(depId));
    });
  }

  /**
   * Atomically claims a pending task whose dependencies are all done.
   */
  claimTask(
    id: string,
    opts: { node?: string; pane?: string; worktree?: string } = {}
  ): { claimed: boolean; task: ExecutionTask | null; reason?: string } {
    const task = this.getTask(id);
    if (!task) {
      return { claimed: false, task: null, reason: `Task "${id}" not found.` };
    }
    if (task.status !== 'pending') {
      return {
        claimed: false,
        task,
        reason: `Task "${id}" is already "${task.status}".`
      };
    }
    const ready = this.listReadyTasks({ item_id: task.item_id });
    if (!ready.some((t) => t.id === id)) {
      return {
        claimed: false,
        task,
        reason: `Task "${id}" is blocked by incomplete dependencies: ${task.blocked_by.join(', ')}`
      };
    }

    const ts = nowIso();
    const res = this.db
      .prepare(
        `UPDATE tasks
         SET status = 'claimed', node = COALESCE(?, node), pane = COALESCE(?, pane), worktree = COALESCE(?, worktree), updated_at = ?
         WHERE id = ? AND status = 'pending'`
      )
      .run(
        opts.node ?? null,
        opts.pane ?? null,
        opts.worktree ?? null,
        ts,
        id
      );

    if (Number(res.changes) === 0) {
      return {
        claimed: false,
        task: this.getTask(id),
        reason: `Task "${id}" was claimed concurrently.`
      };
    }

    this.exportJsonl();
    return { claimed: true, task: this.getTask(id) };
  }

  closeTask(
    id: string,
    opts: { status?: 'done' | 'failed'; result?: string } = {}
  ): { task: ExecutionTask; unblocked: string[] } {
    const finalStatus = opts.status ?? 'done';
    if (!(TASK_STATUSES as readonly string[]).includes(finalStatus)) {
      throw new Error(`Invalid close status: ${finalStatus}`);
    }
    const existing = this.getTask(id);
    if (!existing) {
      throw new Error(`Task "${id}" not found.`);
    }

    const readyBefore = new Set(this.listReadyTasks().map((t) => t.id));
    const ts = nowIso();
    this.db
      .prepare(
        `UPDATE tasks
         SET status = ?, result = COALESCE(?, result), updated_at = ?
         WHERE id = ?`
      )
      .run(finalStatus, opts.result ?? null, ts, id);

    const readyAfter = this.listReadyTasks();
    const unblocked = readyAfter
      .filter((t) => !readyBefore.has(t.id) && t.blocked_by.includes(id))
      .map((t) => t.id);

    this.exportJsonl();
    return { task: this.getTask(id)!, unblocked };
  }

  remember(
    content: string,
    opts: { scope?: string; kind?: MemoryEntry['kind'] } = {}
  ): MemoryEntry {
    const scope = opts.scope ?? 'global';
    const kind = opts.kind ?? 'lesson';
    const ts = nowIso();
    const res = this.db
      .prepare(
        `INSERT INTO memories (scope, kind, content, created_at)
         VALUES (?, ?, ?, ?)`
      )
      .run(scope, kind, content.trim(), ts);
    const insertedId = Number(res.lastInsertRowid);
    this.exportJsonl();
    const row = this.db
      .prepare('SELECT * FROM memories WHERE id = ?')
      .get(insertedId) as Record<string, unknown>;
    return mapMemoryRow(row);
  }

  listMemories(scope?: string, limit = 20): MemoryEntry[] {
    const rows = scope
      ? (this.db
          .prepare(
            `SELECT * FROM memories WHERE scope = ? OR scope = 'global'
             ORDER BY id DESC LIMIT ?`
          )
          .all(scope, limit) as Record<string, unknown>[])
      : (this.db
          .prepare('SELECT * FROM memories ORDER BY id DESC LIMIT ?')
          .all(limit) as Record<string, unknown>[]);
    return rows.map(mapMemoryRow).reverse();
  }

  buildPrimeContext(opts: { role: RoleName; project?: string }): string {
    const lines: string[] = [];
    lines.push(`# rc-team Prime Context (${opts.role.toUpperCase()})`);
    if (opts.project) {
      lines.push(`Project focus: \`${opts.project}\``);
    }
    lines.push('');

    const items = this.listItems(
      opts.project ? { project: opts.project } : {}
    ).filter((i) => i.status !== 'done');
    lines.push('## Active Work Items');
    if (items.length === 0) {
      lines.push('- (none)');
    } else {
      for (const item of items) {
        const ref = item.ref ? ` [${item.ref}]` : '';
        const grp = item.group ? ` (${item.group})` : '';
        lines.push(
          `- ${item.id}${ref}${grp} [${item.project}] status=${item.status} stage=${item.stage} prio=${item.priority}: ${item.title}`
        );
      }
    }

    const ready = this.listReadyTasks();
    const claimed = this.listTasks({ status: 'claimed' });
    lines.push('');
    lines.push('## Ready Tasks');
    if (ready.length === 0) {
      lines.push('- (none)');
    } else {
      for (const t of ready) {
        const caps = t.caps.length > 0 ? ` caps=[${t.caps.join(',')}]` : '';
        lines.push(`- ${t.id} (${t.item_id}) role=${t.role} stage=${t.stage}${caps}: ${t.title}`);
      }
    }

    if (claimed.length > 0) {
      lines.push('');
      lines.push('## In-Flight Claimed Tasks');
      for (const t of claimed) {
        lines.push(
          `- ${t.id} (${t.item_id}) role=${t.role} pane=${t.pane ?? '-'} node=${t.node ?? '-'}: ${t.title}`
        );
      }
    }

    const scope = opts.project ? `project:${opts.project}` : undefined;
    const memories = this.listMemories(scope, 15);
    if (memories.length > 0) {
      lines.push('');
      lines.push('## Persistent Memory');
      for (const m of memories) {
        lines.push(`- [${m.kind}/${m.scope}] ${m.content}`);
      }
    }

    return `${lines.join('\n')}\n`;
  }

  exportJsonl(): void {
    const records: string[] = [];
    for (const item of this.listItems()) {
      records.push(JSON.stringify({ type: 'item', ...item }));
    }
    for (const task of this.listTasks()) {
      records.push(JSON.stringify({ type: 'task', ...task }));
    }
    for (const mem of this.listMemories(undefined, 1000)) {
      records.push(JSON.stringify({ type: 'memory', ...mem }));
    }
    const content = records.length > 0 ? `${records.join('\n')}\n` : '';
    const tmpPath = `${this.jsonlPath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, content, 'utf8');
    fs.renameSync(tmpPath, this.jsonlPath);
  }
}
