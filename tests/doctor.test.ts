import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runDoctor } from '../src/commands/doctor.js';
import { runInit } from '../src/commands/init.js';
import type { CommandRunner } from '../src/drivers/command-runner.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('runDoctor herdr-core & UI checks', () => {
  it('marks ok=false and prints herdr-core install command when hc is missing', async () => {
    const home = await makeTempDir('rc-team-doctor-missing-');
    await runInit({ home });

    const runner: CommandRunner = {
      async run(file) {
        if (file === 'hc') {
          return { exitCode: 1, stdout: '', stderr: 'spawn hc ENOENT' };
        }
        return { exitCode: 127, stdout: '', stderr: 'not found' };
      }
    };

    const report = await runDoctor({ home, skipSsh: true, runner });
    expect(report.ok).toBe(false);
    const coreCheck = report.checks.find((c) => c.name === 'herdr-core');
    expect(coreCheck?.ok).toBe(false);
    expect(coreCheck?.detail).toContain('releases.herdr.dev/core/install.sh');
  });

  it('marks ok=true when hc is present and reports hc-tui when herdr-app is inactive', async () => {
    const home = await makeTempDir('rc-team-doctor-hctui-');
    await runInit({ home });

    const runner: CommandRunner = {
      async run(file) {
        if (file === 'hc') {
          return { exitCode: 0, stdout: 'hc 0.12.0\n', stderr: '' };
        }
        if (file === 'hc-tui') {
          return { exitCode: 0, stdout: 'hc-tui 0.3.1\n', stderr: '' };
        }
        if (file === 'claude') {
          return { exitCode: 0, stdout: 'claude 1.0.0\n', stderr: '' };
        }
        return { exitCode: 127, stdout: '', stderr: 'not found' };
      }
    };

    const report = await runDoctor({ home, skipSsh: true, runner });
    expect(report.ok).toBe(true);
    const coreCheck = report.checks.find((c) => c.name === 'herdr-core');
    expect(coreCheck?.ok).toBe(true);
    expect(coreCheck?.detail).toContain('0.12.0');

    const uiCheck = report.checks.find((c) => c.name === 'herdr-app');
    expect(uiCheck?.ok).toBe(true);
    expect(uiCheck?.detail).toContain('hc-tui detected');
  });

  it('reports headless fallback hint when neither herdr-app nor hc-tui is installed', async () => {
    const home = await makeTempDir('rc-team-doctor-headless-');
    await runInit({ home });

    const runner: CommandRunner = {
      async run(file) {
        if (file === 'hc') {
          return { exitCode: 0, stdout: 'hc 0.12.0\n', stderr: '' };
        }
        return { exitCode: 127, stdout: '', stderr: 'not found' };
      }
    };

    const report = await runDoctor({ home, skipSsh: true, runner });
    expect(report.ok).toBe(true);
    const uiCheck = report.checks.find((c) => c.name === 'herdr-app');
    expect(uiCheck?.detail).toContain('headless mode');
    expect(uiCheck?.detail).toContain('hc-tui');
  });
});
