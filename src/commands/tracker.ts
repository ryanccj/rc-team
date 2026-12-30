import { GitHubAdapter } from '../adapters/github.js';
import { GitLabAdapter } from '../adapters/gitlab.js';
import { JiraBridgeAdapter } from '../adapters/jira.js';
import { LinearAdapter, type FetchLike } from '../adapters/linear.js';
import type { ExternalIssue, TrackerAdapter } from '../adapters/types.js';
import type { Priority, ProjectEntry } from '../core/config-schema.js';
import {
  readGatesPolicy,
  readProjectsConfig
} from '../core/config-store.js';
import {
  evaluateExternalAction,
  type GateEvaluation
} from '../core/gate-engine.js';
import { TeamLedger, type WorkItem } from '../core/ledger.js';
import { getTeamPaths } from '../core/paths.js';
import type { CommandRunner } from '../drivers/command-runner.js';

export function buildTrackerAdapter(
  entry: ProjectEntry,
  deps: { runner?: CommandRunner; fetchImpl?: FetchLike; linearApiKey?: string; jiraBin?: string } = {}
): TrackerAdapter {
  switch (entry.tracker) {
    case 'github':
      return new GitHubAdapter({ repo: entry.tracker_ref, runner: deps.runner });
    case 'gitlab':
      return new GitLabAdapter({ repo: entry.tracker_ref, runner: deps.runner });
    case 'linear':
      return new LinearAdapter({
        apiKey: deps.linearApiKey,
        fetchImpl: deps.fetchImpl
      });
    case 'jira':
      return new JiraBridgeAdapter({ bin: deps.jiraBin, runner: deps.runner });
    case 'none':
      throw new Error('Project tracker is configured as "none".');
  }
}

function normalizePriority(raw?: string): Priority {
  const s = (raw ?? '').toLowerCase();
  if (s.includes('urgent') || s.includes('critical') || s.includes('highest')) {
    return 'urgent';
  }
  if (s.includes('high')) return 'high';
  if (s.includes('low')) return 'low';
  return 'medium';
}

export async function runTrackerList(opts: {
  home?: string;
  project: string;
  limit?: number;
  runner?: CommandRunner;
  fetchImpl?: FetchLike;
  linearApiKey?: string;
}): Promise<ExternalIssue[]> {
  const paths = getTeamPaths(opts.home);
  const projects = await readProjectsConfig(paths);
  const entry = projects.projects[opts.project];
  if (!entry) {
    throw new Error(`Project "${opts.project}" is not registered in projects.yaml.`);
  }
  const adapter = buildTrackerAdapter(entry, opts);
  return adapter.listIssues({
    teamOrRepo: entry.tracker_ref,
    limit: opts.limit
  });
}

export async function runTrackerImport(opts: {
  home?: string;
  project: string;
  ref: string;
  runner?: CommandRunner;
  fetchImpl?: FetchLike;
  linearApiKey?: string;
}): Promise<{ item: WorkItem; created: boolean; issue: ExternalIssue }> {
  const paths = getTeamPaths(opts.home);
  const projects = await readProjectsConfig(paths);
  const entry = projects.projects[opts.project];
  if (!entry) {
    throw new Error(`Project "${opts.project}" is not registered in projects.yaml.`);
  }
  const adapter = buildTrackerAdapter(entry, opts);
  const issue = await adapter.getIssue(opts.ref);
  if (!issue) {
    throw new Error(`External issue "${opts.ref}" not found in ${entry.tracker}.`);
  }

  const ledger = new TeamLedger(paths.ledgerDb, paths.ledgerJsonl);
  try {
    const existing = ledger
      .listItems({ project: opts.project })
      .find((i) => i.ref === issue.ref);

    if (existing) {
      const updated = ledger.setItemStatus(existing.id, issue.status, {
        priority: normalizePriority(issue.priority)
      });
      return { item: updated, created: false, issue };
    }

    const created = ledger.createItem({
      project: opts.project,
      title: issue.title,
      ref: issue.ref,
      group: issue.group,
      status: issue.status,
      priority: normalizePriority(issue.priority),
      ac: issue.body ? issue.body.slice(0, 400) : ''
    });
    return { item: created, created: true, issue };
  } finally {
    ledger.close();
  }
}

export async function runTrackerComment(opts: {
  home?: string;
  itemId: string;
  body: string;
  approved?: boolean;
  runner?: CommandRunner;
  fetchImpl?: FetchLike;
  linearApiKey?: string;
}): Promise<{ sent: boolean; gate: GateEvaluation; ref: string }> {
  const paths = getTeamPaths(opts.home);
  const projects = await readProjectsConfig(paths);
  const gates = await readGatesPolicy(paths);
  const ledger = new TeamLedger(paths.ledgerDb, paths.ledgerJsonl);

  try {
    const item = ledger.getItem(opts.itemId);
    if (!item) throw new Error(`Work item "${opts.itemId}" not found.`);
    if (!item.ref) {
      throw new Error(`Work item "${opts.itemId}" has no external ref.`);
    }
    const entry = projects.projects[item.project];
    if (!entry) {
      throw new Error(`Project "${item.project}" is not registered in projects.yaml.`);
    }

    const gate = evaluateExternalAction(gates, 'comment', entry.autonomy);
    if (gate.decision === 'ask' && !opts.approved) {
      return { sent: false, gate, ref: item.ref };
    }

    const adapter = buildTrackerAdapter(entry, opts);
    await adapter.addComment(item.ref, opts.body);
    return { sent: true, gate, ref: item.ref };
  } finally {
    ledger.close();
  }
}

export async function runTrackerSync(opts: {
  home?: string;
  itemId: string;
  approved?: boolean;
  runner?: CommandRunner;
  fetchImpl?: FetchLike;
  linearApiKey?: string;
}): Promise<{ synced: boolean; gate: GateEvaluation; ref: string; status: WorkItem['status'] }> {
  const paths = getTeamPaths(opts.home);
  const projects = await readProjectsConfig(paths);
  const gates = await readGatesPolicy(paths);
  const ledger = new TeamLedger(paths.ledgerDb, paths.ledgerJsonl);

  try {
    const item = ledger.getItem(opts.itemId);
    if (!item) throw new Error(`Work item "${opts.itemId}" not found.`);
    if (!item.ref) {
      throw new Error(`Work item "${opts.itemId}" has no external ref.`);
    }
    const entry = projects.projects[item.project];
    if (!entry) {
      throw new Error(`Project "${item.project}" is not registered in projects.yaml.`);
    }

    const gate = evaluateExternalAction(gates, 'sync', entry.autonomy);
    if (gate.decision === 'ask' && !opts.approved) {
      return { synced: false, gate, ref: item.ref, status: item.status };
    }

    const adapter = buildTrackerAdapter(entry, opts);
    await adapter.updateStatus(item.ref, item.status);
    return { synced: true, gate, ref: item.ref, status: item.status };
  } finally {
    ledger.close();
  }
}
