import { BUILTIN_AGENTS } from '../core/config-schema.js';
import {
  fileExists,
  readNodesConfig,
  readProjectsConfig,
  readTeamConfig
} from '../core/config-store.js';
import { getTeamPaths } from '../core/paths.js';
import { inspectRcFlowRepo } from '../core/rc-flow-bridge.js';
import {
  SystemCommandRunner,
  type CommandRunner
} from '../drivers/command-runner.js';
import { HerdrAppDriver } from '../drivers/herdr-app.js';
import {
  HERDR_CORE_INSTALL_CMD,
  HerdrDriver
} from '../drivers/herdr.js';

export interface DoctorCheck {
  name: string;
  ok: boolean;
  detail: string;
}

export interface DoctorReport {
  ok: boolean;
  checks: DoctorCheck[];
}

async function checkBinary(
  runner: CommandRunner,
  bin: string,
  versionArg = '--version'
): Promise<{ ok: boolean; detail: string }> {
  const res = await runner.run(bin, [versionArg], { timeoutMs: 5000 });
  if (res.exitCode === 0) {
    const firstLine = (res.stdout || res.stderr).split(/\r?\n/)[0]?.trim() ?? 'ok';
    return { ok: true, detail: firstLine };
  }
  return { ok: false, detail: 'not found in PATH' };
}

export async function runDoctor(opts: {
  home?: string;
  skipSsh?: boolean;
  runner?: CommandRunner;
} = {}): Promise<DoctorReport> {
  const runner = opts.runner ?? new SystemCommandRunner();
  const paths = getTeamPaths(opts.home);
  const checks: DoctorCheck[] = [];

  const major = Number(process.versions.node.split('.')[0] ?? '0');
  checks.push({
    name: 'node',
    ok: major >= 22,
    detail: `v${process.versions.node} (requires >= 22 for node:sqlite)`
  });

  const stateReady = await fileExists(paths.config);
  checks.push({
    name: 'state',
    ok: stateReady,
    detail: stateReady ? paths.home : `Not initialized (${paths.home}); run "rc-team init"`
  });

  const agentsReady = await fileExists(paths.agentsMd);
  checks.push({
    name: 'AGENTS.md',
    ok: agentsReady,
    detail: agentsReady
      ? paths.agentsMd
      : 'missing ~/.team/AGENTS.md; run "rc-team init" or "rc-team update"'
  });

  const config = await readTeamConfig(paths);
  const herdrDriver = new HerdrDriver({ bin: config.herdr, runner });
  const hcStatus = await herdrDriver.checkAvailability();
  checks.push({
    name: 'herdr-core',
    ok: hcStatus.available,
    detail: hcStatus.available
      ? (hcStatus.version ?? 'ok')
      : `${config.herdr} not found in PATH — install: ${HERDR_CORE_INSTALL_CMD}`
  });

  const appDriver = new HerdrAppDriver({ runner });
  const appAvailable = await appDriver.isAvailable();
  const hcTuiCheck = appAvailable
    ? { ok: false, detail: '' }
    : await checkBinary(runner, 'hc-tui');
  checks.push({
    name: 'herdr-app',
    ok: true,
    detail: appAvailable
      ? `connected (layout=${config.layout})`
      : hcTuiCheck.ok
        ? `not active (hc-tui detected: ${hcTuiCheck.detail}; or use "rct attach")`
        : 'not active (headless mode; use "rct attach" or install hc-tui)'
  });

  const detectedAgents: string[] = [];
  for (const agent of BUILTIN_AGENTS) {
    const res = await checkBinary(runner, agent);
    if (res.ok) detectedAgents.push(agent);
  }
  checks.push({
    name: 'agents',
    ok: detectedAgents.length > 0,
    detail:
      detectedAgents.length > 0
        ? `available: ${detectedAgents.join(', ')} (default: ${config.agent})`
        : 'none of claude/codex/copilot/agy found in PATH'
  });

  const ghCheck = await checkBinary(runner, 'gh');
  const glabCheck = await checkBinary(runner, 'glab');
  const linearKey = Boolean(process.env['LINEAR_API_KEY']);
  checks.push({
    name: 'adapters',
    ok: true,
    detail: `gh=${ghCheck.ok ? 'yes' : 'no'}, glab=${glabCheck.ok ? 'yes' : 'no'}, LINEAR_API_KEY=${linearKey ? 'set' : 'unset'}`
  });

  const projects = await readProjectsConfig(paths);
  for (const [slug, entry] of Object.entries(projects.projects)) {
    const exists = await fileExists(entry.path);
    if (!exists) {
      checks.push({
        name: `project:${slug}`,
        ok: false,
        detail: `missing directory ${entry.path}`
      });
      continue;
    }
    const snap = await inspectRcFlowRepo(entry.path);
    checks.push({
      name: `project:${slug}`,
      ok: true,
      detail: `${entry.path} (tracker=${entry.tracker}, forge=${entry.forge}, rc-flow=${snap.initialized ? 'yes' : 'no'})`
    });
  }

  if (!opts.skipSsh) {
    const nodes = await readNodesConfig(paths);
    for (const [name, entry] of Object.entries(nodes.nodes)) {
      if (entry.transport !== 'ssh') continue;
      const host = entry.host ?? name;
      const res = await runner.run(
        'ssh',
        ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=3', host, 'echo ok'],
        { timeoutMs: 5000 }
      );
      checks.push({
        name: `node:${name}`,
        ok: res.exitCode === 0,
        detail:
          res.exitCode === 0
            ? `ssh ${host} reachable (caps: ${entry.caps.join(',')})`
            : `ssh ${host} unreachable`
      });
    }
  }

  const ok = checks
    .filter(
      (c) => c.name === 'node' || c.name === 'state' || c.name === 'herdr-core'
    )
    .every((c) => c.ok);
  return { ok, checks };
}
