import type { ItemStatus } from '../core/config-schema.js';

export interface ExternalIssue {
  ref: string;
  title: string;
  status: ItemStatus;
  priority?: string;
  group?: string;
  url?: string;
  body?: string;
}

export interface TrackerAdapter {
  readonly kind: 'linear' | 'jira' | 'github' | 'gitlab';
  listIssues(opts?: { teamOrRepo?: string; limit?: number }): Promise<ExternalIssue[]>;
  getIssue(ref: string): Promise<ExternalIssue | null>;
  updateStatus(ref: string, status: ItemStatus): Promise<void>;
  addComment(ref: string, body: string): Promise<void>;
}

export interface PullRequestSummary {
  ref: string;
  url: string;
  title: string;
}

export interface ForgeAdapter {
  readonly kind: 'github' | 'gitlab';
  createPullRequest(input: {
    cwd: string;
    title: string;
    body: string;
    base?: string;
    draft?: boolean;
  }): Promise<PullRequestSummary>;
  getCiStatus(cwd: string, ref?: string): Promise<{ state: string; raw: string }>;
}

export function normalizeExternalStatus(raw: string): ItemStatus {
  const s = raw.trim().toLowerCase();
  if (s.includes('done') || s.includes('closed') || s.includes('complete') || s.includes('merged')) {
    return 'done';
  }
  if (s.includes('block') || s.includes('hold')) {
    return 'blocked';
  }
  if (s.includes('progress') || s.includes('doing') || s.includes('review') || s.includes('active')) {
    return 'in_progress';
  }
  if (
    s.includes('todo') ||
    s.includes('to do') ||
    s.includes('to-do') ||
    s.includes('unstarted') ||
    s.includes('ready') ||
    s.includes('open') ||
    s.includes('selected')
  ) {
    return 'todo';
  }
  return 'backlog';
}
