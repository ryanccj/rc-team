import type { ItemStatus } from '../core/config-schema.js';
import {
  normalizeExternalStatus,
  type ExternalIssue,
  type TrackerAdapter
} from './types.js';

export type FetchLike = typeof fetch;

interface LinearIssueNode {
  id: string;
  identifier: string;
  title: string;
  description?: string | null;
  url?: string;
  priorityLabel?: string;
  state?: { name: string; type?: string };
  project?: { name: string } | null;
}

export class LinearAdapter implements TrackerAdapter {
  readonly kind = 'linear' as const;
  private readonly apiKey: string;
  private readonly fetchImpl: FetchLike;
  private readonly endpoint: string;

  constructor(opts: {
    apiKey?: string;
    fetchImpl?: FetchLike;
    endpoint?: string;
  } = {}) {
    this.apiKey = opts.apiKey ?? process.env['LINEAR_API_KEY'] ?? '';
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.endpoint = opts.endpoint ?? 'https://api.linear.app/graphql';
  }

  private async query<T>(
    graphql: string,
    variables: Record<string, unknown> = {}
  ): Promise<T> {
    if (!this.apiKey) {
      throw new Error('LINEAR_API_KEY is not set.');
    }
    const res = await this.fetchImpl(this.endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: this.apiKey
      },
      body: JSON.stringify({ query: graphql, variables })
    });
    if (!res.ok) {
      throw new Error(`Linear API HTTP ${res.status}: ${await res.text()}`);
    }
    const payload = (await res.json()) as {
      data?: T;
      errors?: Array<{ message: string }>;
    };
    if (payload.errors && payload.errors.length > 0) {
      throw new Error(
        `Linear GraphQL error: ${payload.errors.map((e) => e.message).join('; ')}`
      );
    }
    if (!payload.data) {
      throw new Error('Linear API returned empty data.');
    }
    return payload.data;
  }

  private mapNode(node: LinearIssueNode): ExternalIssue {
    return {
      ref: node.identifier,
      title: node.title,
      status: normalizeExternalStatus(node.state?.name ?? node.state?.type ?? ''),
      priority: node.priorityLabel?.toLowerCase(),
      group: node.project?.name ?? undefined,
      url: node.url,
      body: node.description ?? undefined
    };
  }

  async listIssues(
    opts: { teamOrRepo?: string; limit?: number } = {}
  ): Promise<ExternalIssue[]> {
    const first = opts.limit ?? 20;
    const filterClause = opts.teamOrRepo
      ? 'filter: { team: { key: { eq: $team } } }, '
      : '';
    const data = await this.query<{ issues: { nodes: LinearIssueNode[] } }>(
      `query ListIssues($first: Int!, $team: String) {
        issues(${filterClause}first: $first) {
          nodes {
            id identifier title description url priorityLabel
            state { name type }
            project { name }
          }
        }
      }`,
      { first, team: opts.teamOrRepo }
    );
    return data.issues.nodes.map((n) => this.mapNode(n));
  }

  async getIssue(ref: string): Promise<ExternalIssue | null> {
    const data = await this.query<{ issue: LinearIssueNode | null }>(
      `query GetIssue($id: String!) {
        issue(id: $id) {
          id identifier title description url priorityLabel
          state { name type }
          project { name }
        }
      }`,
      { id: ref }
    );
    return data.issue ? this.mapNode(data.issue) : null;
  }

  async updateStatus(ref: string, status: ItemStatus): Promise<void> {
    const targetNameMap: Record<ItemStatus, string[]> = {
      backlog: ['backlog'],
      todo: ['todo', 'unstarted'],
      in_progress: ['in progress', 'started'],
      blocked: ['blocked'],
      done: ['done', 'completed']
    };
    const issueData = await this.query<{
      issue: {
        id: string;
        team: { states: { nodes: Array<{ id: string; name: string; type: string }> } };
      } | null;
    }>(
      `query IssueStates($id: String!) {
        issue(id: $id) {
          id
          team { states { nodes { id name type } } }
        }
      }`,
      { id: ref }
    );
    if (!issueData.issue) {
      throw new Error(`Linear issue "${ref}" not found.`);
    }
    const candidates = targetNameMap[status];
    const match = issueData.issue.team.states.nodes.find((s) =>
      candidates.some(
        (c) => s.name.toLowerCase() === c || s.type.toLowerCase() === c
      )
    );
    if (!match) {
      throw new Error(
        `No Linear workflow state matching "${status}" found for ${ref}.`
      );
    }
    await this.query(
      `mutation UpdateIssueState($id: String!, $stateId: String!) {
        issueUpdate(id: $id, input: { stateId: $stateId }) { success }
      }`,
      { id: issueData.issue.id, stateId: match.id }
    );
  }

  async addComment(ref: string, body: string): Promise<void> {
    const issueData = await this.query<{ issue: { id: string } | null }>(
      `query IssueId($id: String!) { issue(id: $id) { id } }`,
      { id: ref }
    );
    if (!issueData.issue) {
      throw new Error(`Linear issue "${ref}" not found.`);
    }
    await this.query(
      `mutation AddComment($issueId: String!, $body: String!) {
        commentCreate(input: { issueId: $issueId, body: $body }) { success }
      }`,
      { issueId: issueData.issue.id, body }
    );
  }
}
