import { spawn } from 'node:child_process';
import type { NodeEntry, NodesConfig } from '../core/config-schema.js';
import {
  SystemCommandRunner,
  type CommandRunner,
  type RunCommandResult
} from './command-runner.js';

export const HERDR_CORE_INSTALL_CMD =
  'curl -fsSL https://releases.herdr.dev/core/install.sh | sh';
export const HC_TUI_INSTALL_CMD =
  'curl -fsSL https://followcat.github.io/hc-tui/install.sh | sh';

export interface HerdrAvailability {
  available: boolean;
  version?: string;
  detail: string;
}

function formatCommandFailure(res: RunCommandResult): string {
  return (
    res.stderr.trim() ||
    res.stdout.trim() ||
    `command exited with code ${res.exitCode}`
  );
}

export type PaneState = 'idle' | 'working' | 'blocked' | 'done' | 'unknown';
export type PaneLifecycle = 'live' | 'finished';

export interface PaneInfo {
  name: string;
  address?: string;
  agent?: string;
  cwd?: string;
  lifecycle: PaneLifecycle;
  state: PaneState;
  raw: string;
}

export interface SpawnPaneInput {
  name: string;
  command: string;
  args?: string[];
  cwd?: string;
  labels?: Record<string, string>;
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
  if (/\bdone\b|\bexited\b|\bfinished\b|\bexit\b/.test(lower)) return 'done';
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

interface RawHcTerminal {
  address?: string;
  name?: string;
  agent?: string;
  cwd?: string;
  state?: string;
  status?: string;
}

function parseJsonTerminal(t: RawHcTerminal): PaneInfo {
  const label = t.name ?? t.address ?? 'unknown';
  const lifecycle: PaneLifecycle =
    t.state?.toLowerCase() === 'finished' ? 'finished' : 'live';
  const state: PaneState =
    lifecycle === 'finished'
      ? 'done'
      : t.status
        ? parsePaneState(t.status)
        : t.state === 'live' || t.state === 'running'
          ? 'idle'
          : parsePaneState(t.state ?? '');
  return {
    name: label,
    address: t.address,
    agent: t.agent,
    cwd: t.cwd,
    lifecycle,
    state,
    raw: JSON.stringify(t)
  };
}

export class HerdrDriver {
  private readonly runner: CommandRunner;
  private readonly bin: string;

  constructor(opts: { bin?: string; runner?: CommandRunner } = {}) {
    this.bin = opts.bin ?? 'hc';
    this.runner = opts.runner ?? new SystemCommandRunner();
  }

  async checkAvailability(): Promise<HerdrAvailability> {
    const res = await this.runner.run(this.bin, ['--version'], {
      timeoutMs: 5000
    });
    if (res.exitCode === 0) {
      const firstLine =
        (res.stdout || res.stderr).split(/\r?\n/)[0]?.trim() || 'ok';
      return {
        available: true,
        version: firstLine,
        detail: firstLine
      };
    }
    return {
      available: false,
      detail: formatCommandFailure(res)
    };
  }

  async isAvailable(): Promise<boolean> {
    return (await this.checkAvailability()).available;
  }

  async assertAvailable(): Promise<void> {
    const status = await this.checkAvailability();
    if (status.available) return;
    throw new Error(
      [
        `Required herdr-core binary "${this.bin}" was not found in PATH (${status.detail}).`,
        'Install herdr-core:',
        `  ${HERDR_CORE_INSTALL_CMD}`,
        'Or install hc-tui (includes herdr-core) for SSH/headless servers:',
        `  ${HC_TUI_INSTALL_CMD}`
      ].join('\n')
    );
  }

  async spawnPane(
    input: SpawnPaneInput
  ): Promise<{ pane: string; address?: string; stdout: string }> {
    const args = [
      'run',
      '--bg',
      '--no-parent',
      '--no-notify',
      '--outlive-parent',
      '--name',
      input.name
    ];
    if (input.node && input.node.entry.transport === 'ssh') {
      const host = input.node.entry.host ?? input.node.name;
      args.push('--on', host);
    }
    if (input.cwd) {
      args.push('--cwd', input.cwd);
    }
    if (input.labels) {
      for (const [key, value] of Object.entries(input.labels)) {
        args.push('--label', `${key}=${value}`);
      }
    }
    args.push(input.command, ...(input.args ?? []));

    const res = await this.runner.run(this.bin, args, {
      cwd: input.node?.entry.transport === 'ssh' ? undefined : input.cwd
    });
    if (res.exitCode !== 0) {
      throw new Error(
        `Failed to spawn pane "${input.name}" via ${this.bin}: ${formatCommandFailure(res)}`
      );
    }

    const stdout = res.stdout.trim();
    // hc terminal addresses always have a digit immediately after "t" (e.g. t1, t1s, vps/t7).
    // Requiring \d prevents accidentally matching words like "tm" or "terminal".
    const addrMatch = stdout.match(/\b(?:[a-z0-9_-]+\/)?t\d[0-9a-z]*\b/);
    let address = addrMatch ? addrMatch[0] : undefined;
    if (!address) {
      const found = (await this.listPanes()).find(
        (p) => p.name === input.name && p.lifecycle === 'live'
      );
      address = found?.address;
    }
    return {
      pane: input.name,
      address,
      stdout
    };
  }

  async listPanes(opts: { all?: boolean } = {}): Promise<PaneInfo[]> {
    const args = opts.all ? ['ls', '--all', '--json'] : ['ls', '--json'];
    const res = await this.runner.run(this.bin, args);
    if (res.exitCode !== 0) {
      return [];
    }
    const trimmed = res.stdout.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed) as
          | { terminals?: RawHcTerminal[] }
          | RawHcTerminal[];
        const list = Array.isArray(parsed) ? parsed : (parsed.terminals ?? []);
        return list.map(parseJsonTerminal);
      } catch {
        // Fall through to plain-text parsing
      }
    }

    const panes: PaneInfo[] = [];
    for (const rawLine of res.stdout.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (
        !line ||
        line.startsWith('NAME') ||
        line.startsWith('AGENT') ||
        line.startsWith('---')
      ) {
        continue;
      }
      const parts = line.split(/\s+/);
      const name = parts[0];
      if (!name) continue;
      const state = parsePaneState(line);
      panes.push({
        name,
        lifecycle: state === 'done' ? 'finished' : 'live',
        state,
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
        const parsed = JSON.parse(trimmed) as RawHcTerminal;
        return parseJsonTerminal(parsed).state;
      } catch {
        // Fall through to plain-text parsing
      }
    }
    return parsePaneState(`${res.stdout}\n${res.stderr}`);
  }

  async waitForInitialState(
    name: string,
    opts: { timeoutMs?: number; pollIntervalMs?: number } = {}
  ): Promise<PaneState> {
    const timeoutMs = opts.timeoutMs ?? 8000;
    const pollIntervalMs = opts.pollIntervalMs ?? 400;
    const deadline = Date.now() + timeoutMs;

    let lastState: PaneState = 'unknown';
    while (true) {
      lastState = await this.getStatus(name);
      if (
        lastState === 'idle' ||
        lastState === 'blocked' ||
        lastState === 'done'
      ) {
        return lastState;
      }
      if (Date.now() >= deadline) {
        return lastState;
      }
      await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
    }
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
        `Failed to send prompt to "${name}": ${formatCommandFailure(res)}`
      );
    }
  }

  async sendKeys(name: string, keys: string[]): Promise<void> {
    const res = await this.runner.run(this.bin, ['keys', name, ...keys]);
    if (res.exitCode !== 0) {
      throw new Error(
        `Failed to send keys to "${name}": ${formatCommandFailure(res)}`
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
        `Failed waiting for pane "${name}": ${formatCommandFailure(res)}`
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
        `Failed reading pane "${name}": ${formatCommandFailure(res)}`
      );
    }
    return res.stdout;
  }

  async setLabels(
    target: string,
    labels: Record<string, string>
  ): Promise<void> {
    const pairs = Object.entries(labels).map(([k, v]) => `${k}=${v}`);
    if (pairs.length === 0) return;
    const res = await this.runner.run(this.bin, ['label', target, ...pairs]);
    if (res.exitCode !== 0) {
      throw new Error(
        `Failed setting labels on "${target}": ${formatCommandFailure(res)}`
      );
    }
  }

  async killPane(target: string): Promise<void> {
    await this.runner.run(this.bin, ['kill', target]);
  }

  async removePane(target: string): Promise<void> {
    await this.runner.run(this.bin, ['rm', target]);
  }

  async pruneFinishedPanes(filterNames?: string[]): Promise<string[]> {
    const all = await this.listPanes({ all: true });
    const filterSet = filterNames ? new Set(filterNames) : null;
    const removed: string[] = [];
    for (const pane of all) {
      if (pane.lifecycle !== 'finished') continue;
      if (filterSet && !filterSet.has(pane.name)) continue;
      const target = pane.address ?? pane.name;
      await this.removePane(target);
      removed.push(pane.address ? `${pane.name}(${pane.address})` : pane.name);
    }
    return removed;
  }

  async attachPane(target: string): Promise<number> {
    return new Promise((resolve, reject) => {
      const child = spawn(this.bin, ['attach', target], {
        stdio: 'inherit'
      });
      child.on('error', reject);
      child.on('exit', (code) => resolve(code ?? 0));
    });
  }
}
