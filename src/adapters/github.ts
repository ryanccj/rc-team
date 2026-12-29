import type { ItemStatus } from '../core/config-schema.js';
import {
  SystemCommandRunner,
  type CommandRunner
} from '../drivers/command-runner.js';
import {
  normalizeExternalStatus,
  type ExternalIssue,
  type ForgeAdapter,
  type PullRequestSummary,
  type TrackerAdapter
} from './types.js';

export class GitHubAdapter implements TrackerAdapter, ForgeAdapter {
  readonly kind = 'github' as const;
  private readonly runner: CommandRunner;
  private readonly repo?: string;

  constructor(opts: { repo?: string; runner?: CommandRunner } = {}) {
    this.repo = opts.repo;
    this.runner = opts.runner ?? new SystemCommandRunner();
  }

  private repoArgs(override?: string): string[] {
    const target = override ?? this.repo;
    return target ? ['--repo', target] : [];
  }

  async listIssues(
    opts: { teamOrRepo?: string; limit?: number } = {}
  ): Promise<ExternalIssue[]> {
    const args = [
      'issue',
      'list',
      ...this.repoArgs(opts.teamOrRepo),
      '--limit',
      String(opts.limit ?? 20),
      '--json',
      'number,title,state,url,body,labels'
    ];
    const res = await this.runner.run('gh', args);
    if (res.exitCode !== 0) {
      throw new Error(`gh issue list failed: ${res.stderr.trim()}`);
    }
    const items = JSON.parse(res.stdout || '[]') as Array<{
      number: number;
      title: string;
      state: string;
      url?: string;
      body?: string;
      labels?: Array<{ name: string }>;
    }>;
    return items.map((i) => ({
      ref: `#${i.number}`,
      title: i.title,
      status: normalizeExternalStatus(i.state),
      url: i.url,
      body: i.body,
      group: i.labels?.[0]?.name
    }));
  }

  async getIssue(ref: string): Promise<ExternalIssue | null> {
    const num = ref.replace(/^#/, '');
    const res = await this.runner.run('gh', [
      'issue',
      'view',
      num,
      ...this.repoArgs(),
      '--json',
      'number,title,state,url,body,labels'
    ]);
    if (res.exitCode !== 0) return null;
    const i = JSON.parse(res.stdout) as {
      number: number;
      title: string;
      state: string;
      url?: string;
      body?: string;
      labels?: Array<{ name: string }>;
    };
    return {
      ref: `#${i.number}`,
      title: i.title,
      status: normalizeExternalStatus(i.state),
      url: i.url,
      body: i.body,
      group: i.labels?.[0]?.name
    };
  }

  async updateStatus(ref: string, status: ItemStatus): Promise<void> {
    const num = ref.replace(/^#/, '');
    const sub = status === 'done' ? 'close' : 'reopen';
    const res = await this.runner.run('gh', [
      'issue',
      sub,
      num,
      ...this.repoArgs()
    ]);
    if (res.exitCode !== 0) {
      throw new Error(`gh issue ${sub} failed: ${res.stderr.trim()}`);
    }
  }

  async addComment(ref: string, body: string): Promise<void> {
    const num = ref.replace(/^#/, '');
    const res = await this.runner.run('gh', [
      'issue',
      'comment',
      num,
      ...this.repoArgs(),
      '--body',
      body
    ]);
    if (res.exitCode !== 0) {
      throw new Error(`gh issue comment failed: ${res.stderr.trim()}`);
    }
  }

  async createPullRequest(input: {
    cwd: string;
    title: string;
    body: string;
    base?: string;
    draft?: boolean;
  }): Promise<PullRequestSummary> {
    const args = ['pr', 'create', '--title', input.title, '--body', input.body];
    if (input.base) args.push('--base', input.base);
    if (input.draft) args.push('--draft');
    const res = await this.runner.run('gh', args, { cwd: input.cwd });
    if (res.exitCode !== 0) {
      throw new Error(`gh pr create failed: ${res.stderr.trim()}`);
    }
    const url = res.stdout.trim();
    const match = url.match(/\/pull\/(\d+)/);
    return {
      ref: match ? `#${match[1]}` : url,
      url,
      title: input.title
    };
  }

  async getCiStatus(
    cwd: string,
    ref?: string
  ): Promise<{ state: string; raw: string }> {
    const args = ['pr', 'checks'];
    if (ref) args.push(ref.replace(/^#/, ''));
    const res = await this.runner.run('gh', args, { cwd });
    const raw = `${res.stdout}\n${res.stderr}`.trim();
    const state = res.exitCode === 0 ? 'pass' : 'fail';
    return { state, raw };
  }
}
