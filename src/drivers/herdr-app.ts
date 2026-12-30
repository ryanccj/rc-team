import type { LayoutMode } from '../core/config-schema.js';
import {
  SystemCommandRunner,
  type CommandRunner
} from './command-runner.js';

export interface AppTerminalLocation {
  terminal: string;
  paneId: string;
  tabId: string;
  tabName: string;
  spaceId: string;
  spaceName: string;
}

interface RawAppLs {
  spaces?: Array<{
    id: string;
    name: string;
    tabs?: Array<{
      id: string;
      name: string;
      terminals?: Array<{
        terminal: string;
        pane: string;
      }>;
    }>;
  }>;
}

export class HerdrAppDriver {
  private readonly bin: string;
  private readonly runner: CommandRunner;

  constructor(opts: { bin?: string; runner?: CommandRunner } = {}) {
    this.bin = opts.bin ?? 'herdr-app';
    this.runner = opts.runner ?? new SystemCommandRunner();
  }

  async isAvailable(): Promise<boolean> {
    const res = await this.runner.run(this.bin, ['ls'], { timeoutMs: 4000 });
    return res.exitCode === 0 && res.stdout.trim().startsWith('{');
  }

  async getTerminalLocations(): Promise<Map<string, AppTerminalLocation>> {
    const map = new Map<string, AppTerminalLocation>();
    const res = await this.runner.run(this.bin, ['ls'], { timeoutMs: 4000 });
    if (res.exitCode !== 0) return map;
    try {
      const parsed = JSON.parse(res.stdout) as RawAppLs;
      for (const space of parsed.spaces ?? []) {
        for (const tab of space.tabs ?? []) {
          for (const term of tab.terminals ?? []) {
            map.set(term.terminal, {
              terminal: term.terminal,
              paneId: term.pane,
              tabId: tab.id,
              tabName: tab.name,
              spaceId: space.id,
              spaceName: space.name
            });
          }
        }
      }
    } catch {
      return map;
    }
    return map;
  }

  private async runDo(command: string, args: string[] = []): Promise<boolean> {
    const res = await this.runner.run(this.bin, ['do', command, ...args], {
      timeoutMs: 5000
    });
    return res.exitCode === 0;
  }

  async getSpaces(): Promise<Array<{ id: string; name: string; active?: boolean }>> {
    const res = await this.runner.run(this.bin, ['ls'], { timeoutMs: 4000 });
    if (res.exitCode !== 0) return [];
    try {
      const parsed = JSON.parse(res.stdout) as {
        spaces?: Array<{ id: string; name: string; active?: boolean }>;
      };
      return parsed.spaces ?? [];
    } catch {
      return [];
    }
  }

  private async ensureTargetSpace(
    locations: Map<string, AppTerminalLocation>,
    pmAddr?: string,
    tmAddr?: string
  ): Promise<void> {
    const existingSpaceId =
      (pmAddr ? locations.get(pmAddr)?.spaceId : undefined) ??
      (tmAddr ? locations.get(tmAddr)?.spaceId : undefined);
    if (existingSpaceId) {
      await this.runDo('space.select', ['--id', existingSpaceId]);
      return;
    }
    const spaces = await this.getSpaces();
    const teamSpace = spaces.find(
      (s) => s.name === '.team' || s.name === 'rc-team' || s.name === 'team'
    );
    if (teamSpace) {
      await this.runDo('space.select', ['--id', teamSpace.id]);
    }
  }

  private async keepTerminalWithRetry(
    addr: string,
    place: 'tab' | 'right' | 'down',
    timeoutMs = 4000
  ): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (true) {
      const ok = await this.runDo('terminal.keep', [
        '--terminal',
        addr,
        '--place',
        place
      ]);
      if (ok) return true;
      if (Date.now() >= deadline) return false;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }

  private async waitForTerminalLocation(
    addr: string,
    timeoutMs = 2500
  ): Promise<AppTerminalLocation | undefined> {
    const deadline = Date.now() + timeoutMs;
    while (true) {
      const locs = await this.getTerminalLocations();
      const found = locs.get(addr);
      if (found) return found;
      if (Date.now() >= deadline) return undefined;
      await new Promise((resolve) => setTimeout(resolve, 120));
    }
  }

  /**
   * Arranges PM and/or TM terminals inside the open herdr-app window without
   * restarting any live agent process. Returns true when layout commands were
   * applied, false when herdr-app is unavailable or layout is headless.
   */
  async arrangeRolePanes(opts: {
    pmAddr?: string;
    tmAddr?: string;
    layout: LayoutMode;
  }): Promise<boolean> {
    if (opts.layout === 'headless') return false;
    if (!(await this.isAvailable())) return false;

    const locations = await this.getTerminalLocations();
    await this.ensureTargetSpace(locations, opts.pmAddr, opts.tmAddr);

    if (opts.layout === 'tab') {
      const pairs: Array<{ addr?: string; label: string }> = [
        { addr: opts.pmAddr, label: 'PM' },
        { addr: opts.tmAddr, label: 'TM' }
      ];
      const pmLoc = opts.pmAddr ? locations.get(opts.pmAddr) : undefined;
      const tmLoc = opts.tmAddr ? locations.get(opts.tmAddr) : undefined;
      const currentlySplitTogether =
        Boolean(pmLoc && tmLoc && pmLoc.tabId === tmLoc.tabId);

      if (currentlySplitTogether && opts.tmAddr) {
        await this.runDo('terminal.park', ['--terminal', opts.tmAddr]);
      }

      const freshLocs = currentlySplitTogether
        ? await this.getTerminalLocations()
        : locations;

      for (const pair of pairs) {
        if (!pair.addr) continue;
        const loc = freshLocs.get(pair.addr);
        if (!loc) {
          await this.keepTerminalWithRetry(pair.addr, 'tab');
        }
        const finalLoc = await this.waitForTerminalLocation(pair.addr);
        if (finalLoc) {
          await this.runDo('tab.rename', [
            '--id',
            finalLoc.tabId,
            '--name',
            pair.label
          ]);
          await this.runDo('pane.rename', [
            '--pane',
            finalLoc.paneId,
            '--name',
            pair.label
          ]);
        }
      }
      return true;
    }

    // layout === 'split'
    if (opts.pmAddr) {
      if (!locations.has(opts.pmAddr)) {
        await this.keepTerminalWithRetry(opts.pmAddr, 'tab');
      }
      const pmLoc = await this.waitForTerminalLocation(opts.pmAddr);
      const afterPm = await this.getTerminalLocations();

      if (opts.tmAddr) {
        const tmLoc = afterPm.get(opts.tmAddr);
        const alreadySplitWithPm = Boolean(
          pmLoc && tmLoc && pmLoc.tabId === tmLoc.tabId
        );
        if (!alreadySplitWithPm) {
          if (tmLoc) {
            await this.runDo('terminal.park', ['--terminal', opts.tmAddr]);
          }
          await this.runDo('pane.focus', ['--terminal', opts.pmAddr]);
          await this.keepTerminalWithRetry(opts.tmAddr, 'right');
        }
      }

      const finalPm = await this.waitForTerminalLocation(opts.pmAddr);
      const finalTm = opts.tmAddr
        ? await this.waitForTerminalLocation(opts.tmAddr)
        : undefined;
      if (finalPm) {
        await this.runDo('tab.rename', [
          '--id',
          finalPm.tabId,
          '--name',
          finalTm ? 'PM | TM' : 'PM'
        ]);
        await this.runDo('pane.rename', [
          '--pane',
          finalPm.paneId,
          '--name',
          'PM'
        ]);
      }
      if (finalTm) {
        await this.runDo('pane.rename', [
          '--pane',
          finalTm.paneId,
          '--name',
          'TM'
        ]);
      }
    } else if (opts.tmAddr) {
      if (!locations.has(opts.tmAddr)) {
        await this.keepTerminalWithRetry(opts.tmAddr, 'tab');
      }
      const finalTm = await this.waitForTerminalLocation(opts.tmAddr);
      if (finalTm) {
        await this.runDo('tab.rename', ['--id', finalTm.tabId, '--name', 'TM']);
        await this.runDo('pane.rename', [
          '--pane',
          finalTm.paneId,
          '--name',
          'TM'
        ]);
      }
    }

    return true;
  }
}
