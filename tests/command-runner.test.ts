import path from 'node:path';
import os from 'node:os';
import { describe, expect, it } from 'vitest';
import { SystemCommandRunner } from '../src/drivers/command-runner.js';

describe('SystemCommandRunner error propagation', () => {
  const runner = new SystemCommandRunner();

  it('surfaces ENOENT error message when binary does not exist', async () => {
    const res = await runner.run('rc-team-nonexistent-binary-xyz', ['--version']);
    expect(res.exitCode).not.toBe(0);
    expect(res.stderr).toContain('ENOENT');
  });

  it('surfaces ENOENT error message when cwd does not exist', async () => {
    const missingDir = path.join(
      os.tmpdir(),
      `rc-team-missing-cwd-${Date.now()}-${Math.random().toString(16).slice(2)}`
    );
    const res = await runner.run(process.execPath, ['-e', 'process.exit(0)'], {
      cwd: missingDir
    });
    expect(res.exitCode).not.toBe(0);
    expect(res.stderr).toContain('ENOENT');
  });

  it('surfaces signal/timeout detail when command times out', async () => {
    const res = await runner.run(
      process.execPath,
      ['-e', 'setTimeout(() => {}, 5000)'],
      { timeoutMs: 120 }
    );
    expect(res.exitCode).not.toBe(0);
    expect(res.stderr).toMatch(/SIGTERM|terminated|120ms/i);
  });

  it('surfaces non-empty error detail on silent non-zero exit', async () => {
    const res = await runner.run(process.execPath, ['-e', 'process.exit(2)']);
    expect(res.exitCode).toBe(2);
    expect(res.stderr.trim().length).toBeGreaterThan(0);
  });
});
