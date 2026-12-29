import type { NodeEntry, NodesConfig } from '../core/config-schema.js';
import {
  SystemCommandRunner,
  type CommandRunner
} from './command-runner.js';

export type PaneState = 'idle' | 'working' | 'blocked' | 'done' | 'unknown';

export interface PaneInfo {
  name: string;
  address?: string;
  agent?: string;
  cwd?: string;
  state: PaneState;
  raw: string;
}

export interface SpawnPaneInput {
  name: string;
  command: string;
  args?: string[];
  cwd?: string;
  node?: { name: string; entry: NodeEntry };
}

export class PaneNotIdleError extends Error {
  readonly pane: string;
  readonly state: PaneState;

  constructor(pane: string, state: PaneState) {
    super(
      `Refused to send prompt to pane "${pane}" because its current state is "${state}" (expected "idle").`
    );
    this.name = 'PaneNotIdleError';
    this.pane = pane;
    this.state = state;
  }
}

export function parsePaneState(text: string): PaneState {
  const lower = text.toLowerCase();
  if (/\bblocked\b/.test(lower)) return 'blocked';
  if (/\bworking\b/.test(lower)) return 'working';
  if (/\bidle\b/.test(lower)) return 'idle';
  if (/\bdone\b|\bexited\b/.test(lower)) return 'done';
  return 'unknown';
}

export function selectNode(
  nodesConfig: NodesConfig,
  requiredCaps: string[] = [],
  explicitNode?: string,
  activePerNode: Record<string, number> = {}
): { name: string; entry: NodeEntry } {
  if (explicitNode) {
    const entry = nodesConfig.nodes[explicitNode];
    if (!entry) {
      throw new Error(
        `Node "${explicitNode}" is not registered in nodes.yaml.`
      );
    }
    return { name: explicitNode, entry };
  }

  let firstMatching: { name: string; entry: NodeEntry } | null = null;
  for (const [name, entry] of Object.entries(nodesConfig.nodes)) {
    const capSet = new Set(entry.caps.map((c) => c.toLowerCase()));
    const matchesAll = requiredCaps.every((c) => capSet.has(c.toLowerCase()));
    if (!matchesAll) continue;
    if (!firstMatching) firstMatching = { name, entry };

    const active = activePerNode[name] ?? 0;
    if (entry.max_jobs === undefined || active < entry.max_jobs) {
      return { name, entry };
    }
  }

  if (firstMatching) {
    throw new Error(
      `All matching nodes for capabilities [${requiredCaps.join(', ')}] have reached their max_jobs limit.`
    );
  }

  throw new Error(
    `No registered node in nodes.yaml satisfies required capabilities [${requiredCaps.join(', ')}].`
  );
}

export class HerdrDriver {
  private readonly runner: CommandRunner;
  private readonly bin: string;

  constructor(opts: { bin?: string; runner?: CommandRunner } = {}) {
    this.bin = opts.bin ?? 'hc';
    this.runner = opts.runner ?? new SystemCommandRunner();
  }

  async isAvailable(): Promise<boolean> {
    const res = await this.runner.run(this.bin, ['--version']);
    return res.exitCode === 0;
  }

  async spawnPane(input: SpawnPaneInput): Promise<{ pane: string; stdout: string }> {
    const args = ['run', '--bg', '--name', input.name];
    if (input.node && input.node.entry.transport === 'ssh') {
      const host = input.node.entry.host ?? input.node.name;
      args.push('--on', host);
    }
    args.push(input.command, ...(input.args ?? []));

    const res = await this.runner.run(this.bin, args, {
      cwd: input.node?.entry.transport === 'ssh' ? undefined : input.cwd
    });
    if (res.exitCode !== 0) {
      throw new Error(
        `Failed to spawn pane "${input.name}" via ${this.bin}: ${res.stderr.trim() || res.stdout.trim()}`
      );
    }
    return { pane: input.name, stdout: res.stdout.trim() };
  }

  async listPanes(): Promise<PaneInfo[]> {
    const res = await this.runner.run(this.bin, ['ls', '--json']);
    if (res.exitCode !== 0) {
      return [];
    }
    const trimmed = res.stdout.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed) as
          | {
              terminals?: Array<{
                address?: string;
                name?: string;
                agent?: string;
                cwd?: string;
                state?: string;
                status?: string;
              }>;
            }
          | Array<{
              address?: string;
              name?: string;
              agent?: string;
              cwd?: string;
              state?: string;
              status?: string;
            }>;
        const list = Array.isArray(parsed) ? parsed : (parsed.terminals ?? []);
        return list.map((t) => {
          const label = t.name ?? t.address ?? 'unknown';
          const rawState = `${t.status ?? ''} ${t.state ?? ''}`.trim();
          const state: PaneState =
            rawState.toLowerCase().includes('live') ||
            rawState.toLowerCase().includes('running')
              ? parsePaneState(t.status ?? 'idle')
              : parsePaneState(rawState);
          return {
            name: label,
            address: t.address,
            agent: t.agent,
            cwd: t.cwd,
            state,
            raw: JSON.stringify(t)
          };
        });
      } catch {
        // Fall through to plain-text parsing
      }
    }

    const panes: PaneInfo[] = [];
    for (const rawLine of res.stdout.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('NAME') || line.startsWith('AGENT') || line.startsWith('---')) {
        continue;
      }
      const parts = line.split(/\s+/);
      const name = parts[0];
      if (!name) continue;
      panes.push({
        name,
        state: parsePaneState(line),
        raw: line
      });
    }
    return panes;
  }

  async getStatus(name: string): Promise<PaneState> {
    const res = await this.runner.run(this.bin, ['get', name, '--json']);
    if (res.exitCode !== 0) {
      return 'unknown';
    }
    const trimmed = res.stdout.trim();
    if (trimmed.startsWith('{')) {
      try {
        const parsed = JSON.parse(trimmed) as {
          status?: string;
          state?: string;
        };
        const rawState = `${parsed.status ?? ''} ${parsed.state ?? ''}`.trim();
        if (parsed.status) return parsePaneState(parsed.status);
        if (parsed.state === 'live' || parsed.state === 'running') return 'idle';
        return parsePaneState(rawState);
      } catch {
        // Fall through to plain-text parsing
      }
    }
    return parsePaneState(`${res.stdout}\n${res.stderr}`);
  }

  async sendPrompt(
    name: string,
    message: string,
    opts: { requireIdle?: boolean } = {}
  ): Promise<void> {
    const requireIdle = opts.requireIdle ?? true;
    if (requireIdle) {
      const state = await this.getStatus(name);
      if (state !== 'idle') {
        throw new PaneNotIdleError(name, state);
      }
    }
    const res = await this.runner.run(this.bin, ['send', name, message]);
    if (res.exitCode !== 0) {
      throw new Error(
        `Failed to send prompt to "${name}": ${res.stderr.trim() || res.stdout.trim()}`
      );
    }
  }

  async sendKeys(name: string, keys: string[]): Promise<void> {
    const res = await this.runner.run(this.bin, ['keys', name, ...keys]);
    if (res.exitCode !== 0) {
      throw new Error(
        `Failed to send keys to "${name}": ${res.stderr.trim() || res.stdout.trim()}`
      );
    }
  }

  async waitPane(
    name: string,
    opts: { output?: string; timeoutMs?: number } = {}
  ): Promise<string> {
    const args = ['wait', name];
    if (opts.output) {
      args.push('--output', opts.output);
    }
    const res = await this.runner.run(this.bin, args, {
      timeoutMs: opts.timeoutMs ?? 300_000
    });
    if (res.exitCode !== 0) {
      throw new Error(
        `Failed waiting for pane "${name}": ${res.stderr.trim() || res.stdout.trim()}`
      );
    }
    return res.stdout;
  }

  async readPane(name: string, lines = 80): Promise<string> {
    const res = await this.runner.run(this.bin, [
      'read',
      name,
      '--lines',
      String(lines)
    ]);
    if (res.exitCode !== 0) {
      throw new Error(
        `Failed reading pane "${name}": ${res.stderr.trim() || res.stdout.trim()}`
      );
    }
    return res.stdout;
  }

  async killPane(name: string): Promise<void> {
    await this.runner.run(this.bin, ['kill', name]);
  }

  async removePane(name: string): Promise<void> {
    await this.runner.run(this.bin, ['rm', name]);
  }
}
