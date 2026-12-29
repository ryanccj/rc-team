import type { ItemStatus } from '../core/config-schema.js';
import {
  SystemCommandRunner,
  type CommandRunner
} from '../drivers/command-runner.js';
import {
  normalizeExternalStatus,
  type ExternalIssue,
  type TrackerAdapter
} from './types.js';

/**
 * Pluggable Jira bridge: invokes a configurable CLI binary (default `jira` or a
 * user-local wrapper placed under `~/.team/adapters/`) so authentication stays
 * strictly in the local environment.
 */
export class JiraBridgeAdapter implements TrackerAdapter {
  readonly kind = 'jira' as const;
  private readonly bin: string;
  private readonly runner: CommandRunner;

  constructor(opts: { bin?: string; runner?: CommandRunner } = {}) {
    this.bin = opts.bin ?? 'jira';
    this.runner = opts.runner ?? new SystemCommandRunner();
  }

  async listIssues(
    opts: { teamOrRepo?: string; limit?: number } = {}
  ): Promise<ExternalIssue[]> {
    const args = ['issue', 'list', '--raw'];
    if (opts.teamOrRepo) args.push('--project', opts.teamOrRepo);
    if (opts.limit) args.push('--paginate', String(opts.limit));
    const res = await this.runner.run(this.bin, args);
    if (res.exitCode !== 0) {
      throw new Error(
        `Jira bridge (${this.bin}) list failed: ${res.stderr.trim()}`
      );
    }
    const items = JSON.parse(res.stdout || '[]') as Array<{
      key: string;
      fields?: {
        summary?: string;
        status?: { name?: string };
        priority?: { name?: string };
        parent?: { key?: string };
        description?: string;
      };
    }>;
    return items.map((i) => ({
      ref: i.key,
      title: i.fields?.summary ?? i.key,
      status: normalizeExternalStatus(i.fields?.status?.name ?? ''),
      priority: i.fields?.priority?.name?.toLowerCase(),
      group: i.fields?.parent?.key,
      body: i.fields?.description
    }));
  }

  async getIssue(ref: string): Promise<ExternalIssue | null> {
    const res = await this.runner.run(this.bin, ['issue', 'view', ref, '--raw']);
    if (res.exitCode !== 0) return null;
    const i = JSON.parse(res.stdout) as {
      key: string;
      fields?: {
        summary?: string;
        status?: { name?: string };
        priority?: { name?: string };
        parent?: { key?: string };
        description?: string;
      };
    };
    return {
      ref: i.key,
      title: i.fields?.summary ?? i.key,
      status: normalizeExternalStatus(i.fields?.status?.name ?? ''),
      priority: i.fields?.priority?.name?.toLowerCase(),
      group: i.fields?.parent?.key,
      body: i.fields?.description
    };
  }

  async updateStatus(ref: string, status: ItemStatus): Promise<void> {
    const jiraStatusMap: Record<ItemStatus, string> = {
      backlog: 'Backlog',
      todo: 'To Do',
      in_progress: 'In Progress',
      blocked: 'Blocked',
      done: 'Done'
    };
    const res = await this.runner.run(this.bin, [
      'issue',
      'move',
      ref,
      jiraStatusMap[status]
    ]);
    if (res.exitCode !== 0) {
      throw new Error(`Jira bridge move failed: ${res.stderr.trim()}`);
    }
  }

  async addComment(ref: string, body: string): Promise<void> {
    const res = await this.runner.run(this.bin, [
      'issue',
      'comment',
      'add',
      ref,
      body
    ]);
    if (res.exitCode !== 0) {
      throw new Error(`Jira bridge comment failed: ${res.stderr.trim()}`);
    }
  }
}
