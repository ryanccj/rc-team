import { describe, expect, it } from 'vitest';
import { GitHubAdapter } from '../src/adapters/github.js';
import { GitLabAdapter } from '../src/adapters/gitlab.js';
import { JiraBridgeAdapter } from '../src/adapters/jira.js';
import { LinearAdapter } from '../src/adapters/linear.js';
import type {
  CommandRunner,
  RunCommandResult
} from '../src/drivers/command-runner.js';

function stubRunner(
  handler: (file: string, args: string[]) => RunCommandResult
): CommandRunner {
  return {
    async run(file, args) {
      return handler(file, args);
    }
  };
}

describe('Tracker & Forge Adapters', () => {
  it('parses GitHub issues and PR creation via gh CLI', async () => {
    const adapter = new GitHubAdapter({
      repo: 'ryanccj/rc-team',
      runner: stubRunner((file, args) => {
        expect(file).toBe('gh');
        if (args[0] === 'issue') {
          return {
            exitCode: 0,
            stdout: JSON.stringify([
              {
                number: 12,
                title: 'Add Linear adapter',
                state: 'OPEN',
                url: 'https://github.com/ryanccj/rc-team/issues/12',
                labels: [{ name: 'mvp' }]
              }
            ]),
            stderr: ''
          };
        }
        return {
          exitCode: 0,
          stdout: 'https://github.com/ryanccj/rc-team/pull/15\n',
          stderr: ''
        };
      })
    });

    const issues = await adapter.listIssues();
    expect(issues[0]?.ref).toBe('#12');
    expect(issues[0]?.status).toBe('todo');
    expect(issues[0]?.group).toBe('mvp');

    const pr = await adapter.createPullRequest({
      cwd: '/tmp',
      title: 'feat: linear adapter',
      body: 'body'
    });
    expect(pr.ref).toBe('#15');
  });

  it('parses Linear issues via GraphQL fetch', async () => {
    const fakeFetch = (async () =>
      new Response(
        JSON.stringify({
          data: {
            issues: {
              nodes: [
                {
                  id: 'uuid-1',
                  identifier: 'ENG-42',
                  title: 'GPU worker routing',
                  state: { name: 'In Progress', type: 'started' },
                  project: { name: 'Infra' },
                  priorityLabel: 'High'
                }
              ]
            }
          }
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )) as unknown as typeof fetch;

    const linear = new LinearAdapter({
      apiKey: 'lin_test_key',
      fetchImpl: fakeFetch
    });

    const issues = await linear.listIssues({ teamOrRepo: 'ENG' });
    expect(issues[0]?.ref).toBe('ENG-42');
    expect(issues[0]?.status).toBe('in_progress');
    expect(issues[0]?.group).toBe('Infra');
  });

  it('parses GitLab MRs and Jira bridge issues', async () => {
    const gitlab = new GitLabAdapter({
      runner: stubRunner((file) => {
        expect(file).toBe('glab');
        return {
          exitCode: 0,
          stdout: 'https://gitlab.example.com/team/app/-/merge_requests/9\n',
          stderr: ''
        };
      })
    });
    const mr = await gitlab.createPullRequest({
      cwd: '/tmp',
      title: 'feat: mr',
      body: 'desc'
    });
    expect(mr.ref).toBe('!9');

    const jira = new JiraBridgeAdapter({
      bin: 'custom-jira',
      runner: stubRunner((file) => {
        expect(file).toBe('custom-jira');
        return {
          exitCode: 0,
          stdout: JSON.stringify([
            {
              key: 'PROJ-77',
              fields: {
                summary: 'Customer batch export',
                status: { name: 'To Do' },
                parent: { key: 'PROJ-10' }
              }
            }
          ]),
          stderr: ''
        };
      })
    });
    const jiraIssues = await jira.listIssues({ teamOrRepo: 'PROJ' });
    expect(jiraIssues[0]?.ref).toBe('PROJ-77');
    expect(jiraIssues[0]?.status).toBe('todo');
    expect(jiraIssues[0]?.group).toBe('PROJ-10');
  });
});
