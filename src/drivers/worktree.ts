import path from 'node:path';
import {
  SystemCommandRunner,
  type CommandRunner
} from './command-runner.js';

export interface WorktreeResult {
  path: string;
  branch: string;
}

export async function createWorkerWorktree(
  repoPath: string,
  slug: string,
  runner: CommandRunner = new SystemCommandRunner()
): Promise<WorktreeResult> {
  const safeSlug = slug.replace(/[^a-zA-Z0-9_-]/g, '-');
  const worktreePath = path.join(repoPath, '.worktrees', safeSlug);
  const branch = `rc-team/${safeSlug}`;

  const res = await runner.run(
    'git',
    ['worktree', 'add', '-b', branch, worktreePath],
    { cwd: repoPath }
  );
  if (res.exitCode !== 0) {
    // Fallback if branch already exists
    const retry = await runner.run(
      'git',
      ['worktree', 'add', worktreePath, branch],
      { cwd: repoPath }
    );
    if (retry.exitCode !== 0) {
      throw new Error(
        `Failed to create git worktree at ${worktreePath}: ${retry.stderr.trim() || res.stderr.trim()}`
      );
    }
  }
  return { path: worktreePath, branch };
}

export async function removeWorkerWorktree(
  repoPath: string,
  worktreePath: string,
  runner: CommandRunner = new SystemCommandRunner()
): Promise<void> {
  const res = await runner.run(
    'git',
    ['worktree', 'remove', '--force', worktreePath],
    { cwd: repoPath }
  );
  if (res.exitCode !== 0) {
    throw new Error(
      `Failed to remove git worktree ${worktreePath}: ${res.stderr.trim()}`
    );
  }
}
