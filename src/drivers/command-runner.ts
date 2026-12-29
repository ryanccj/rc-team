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
        stdout?: string;
        stderr?: string;
        message?: string;
      };
      return {
        exitCode: typeof err.code === 'number' ? err.code : 1,
        stdout: String(err.stdout ?? ''),
        stderr: String(err.stderr ?? err.message ?? '')
      };
    }
  }
}
