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

export class GitLabAdapter implements TrackerAdapter, ForgeAdapter {
  readonly kind = 'gitlab' as const;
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
    const res = await this.runner.run('glab', [
      'issue',
      'list',
      ...this.repoArgs(opts.teamOrRepo),
      '--per-page',
      String(opts.limit ?? 20),
      '--output',
      'json'
    ]);
    if (res.exitCode !== 0) {
      throw new Error(`glab issue list failed: ${res.stderr.trim()}`);
    }
    const items = JSON.parse(res.stdout || '[]') as Array<{
      iid: number;
      title: string;
      state: string;
      web_url?: string;
      description?: string;
      labels?: string[];
    }>;
    return items.map((i) => ({
      ref: `#${i.iid}`,
      title: i.title,
      status: normalizeExternalStatus(i.state),
      url: i.web_url,
      body: i.description,
      group: i.labels?.[0]
    }));
  }

  async getIssue(ref: string): Promise<ExternalIssue | null> {
    const num = ref.replace(/^#/, '');
    const res = await this.runner.run('glab', [
      'issue',
      'view',
      num,
      ...this.repoArgs(),
      '--output',
      'json'
    ]);
    if (res.exitCode !== 0) return null;
    const i = JSON.parse(res.stdout) as {
      iid: number;
      title: string;
      state: string;
      web_url?: string;
      description?: string;
      labels?: string[];
    };
    return {
      ref: `#${i.iid}`,
      title: i.title,
      status: normalizeExternalStatus(i.state),
      url: i.web_url,
      body: i.description,
      group: i.labels?.[0]
    };
  }

  async updateStatus(ref: string, status: ItemStatus): Promise<void> {
    const num = ref.replace(/^#/, '');
    const sub = status === 'done' ? 'close' : 'reopen';
    const res = await this.runner.run('glab', [
      'issue',
      sub,
      num,
      ...this.repoArgs()
    ]);
    if (res.exitCode !== 0) {
      throw new Error(`glab issue ${sub} failed: ${res.stderr.trim()}`);
    }
  }

  async addComment(ref: string, body: string): Promise<void> {
    const num = ref.replace(/^#/, '');
    const res = await this.runner.run('glab', [
      'issue',
      'note',
      num,
      ...this.repoArgs(),
      '--message',
      body
    ]);
    if (res.exitCode !== 0) {
      throw new Error(`glab issue note failed: ${res.stderr.trim()}`);
    }
  }

  async createPullRequest(input: {
    cwd: string;
    title: string;
    body: string;
    base?: string;
    draft?: boolean;
  }): Promise<PullRequestSummary> {
    const args = [
      'mr',
      'create',
      '--title',
      input.title,
      '--description',
      input.body,
      '--yes'
    ];
    if (input.base) args.push('--target-branch', input.base);
    if (input.draft) args.push('--draft');
    const res = await this.runner.run('glab', args, { cwd: input.cwd });
    if (res.exitCode !== 0) {
      throw new Error(`glab mr create failed: ${res.stderr.trim()}`);
    }
    const url = res.stdout.trim();
    const match = url.match(/\/merge_requests\/(\d+)/);
    return {
      ref: match ? `!${match[1]}` : url,
      url,
      title: input.title
    };
  }

  async getCiStatus(
    cwd: string,
    ref?: string
  ): Promise<{ state: string; raw: string }> {
    const args = ['ci', 'status'];
    if (ref) args.push('--branch', ref);
    const res = await this.runner.run('glab', args, { cwd });
    const raw = `${res.stdout}\n${res.stderr}`.trim();
    const state = res.exitCode === 0 ? 'pass' : 'fail';
    return { state, raw };
  }
}
