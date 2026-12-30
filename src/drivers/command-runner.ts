import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface RunCommandOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
}

export interface RunCommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface CommandRunner {
  run(
    file: string,
    args: string[],
    options?: RunCommandOptions
  ): Promise<RunCommandResult>;
}

export class SystemCommandRunner implements CommandRunner {
  async run(
    file: string,
    args: string[],
    options: RunCommandOptions = {}
  ): Promise<RunCommandResult> {
    try {
      const { stdout, stderr } = await execFileAsync(file, args, {
        cwd: options.cwd,
        env: options.env ?? process.env,
        timeout: options.timeoutMs ?? 60_000,
        maxBuffer: 10 * 1024 * 1024
      });
      return {
        exitCode: 0,
        stdout: String(stdout),
        stderr: String(stderr)
      };
    } catch (error) {
      const err = error as {
        code?: number | string;
        killed?: boolean;
        signal?: NodeJS.Signals | null;
        stdout?: string;
        stderr?: string;
        message?: string;
      };
      const exitCode = typeof err.code === 'number' ? err.code : 1;
      const stdout = String(err.stdout ?? '');
      const rawStderr = String(err.stderr ?? '');
      let stderr = rawStderr;
      if (stderr.trim().length === 0) {
        if (err.killed && err.signal) {
          const timeoutNote =
            options.timeoutMs !== undefined ? ` after ${options.timeoutMs}ms` : '';
          stderr = `Command "${file}" terminated by ${err.signal}${timeoutNote}`;
        } else if (err.message && err.message.trim().length > 0) {
          stderr = err.message.trim();
        } else {
          stderr = `Command "${file}" failed with exit code ${exitCode}`;
        }
      }
      return {
        exitCode,
        stdout,
        stderr
      };
    }
  }
}
