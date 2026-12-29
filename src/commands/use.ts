import { ROLES, type RoleName } from '../core/config-schema.js';
import {
  isKnownAgent,
  readTeamConfig,
  resolveRoleAgent,
  writeTeamConfig,
  type ResolvedAgentLaunch
} from '../core/config-store.js';
import { getTeamPaths } from '../core/paths.js';

export interface UseSummary {
  globalAgent: string;
  globalModel?: string;
  roles: Record<RoleName, ResolvedAgentLaunch>;
}

export async function getUseSummary(opts: { home?: string } = {}): Promise<UseSummary> {
  const paths = getTeamPaths(opts.home);
  const config = await readTeamConfig(paths);
  const roles = {} as Record<RoleName, ResolvedAgentLaunch>;
  for (const role of ROLES) {
    roles[role] = resolveRoleAgent(config, role);
  }
  return {
    globalAgent: config.agent,
    globalModel: config.model,
    roles
  };
}

export async function runUse(opts: {
  home?: string;
  target?: string;
  agent?: string;
  model?: string;
  clear?: boolean;
}): Promise<UseSummary> {
  const paths = getTeamPaths(opts.home);
  const config = await readTeamConfig(paths);

  if (!opts.target && !opts.agent) {
    return getUseSummary(opts);
  }

  const isRole =
    opts.target !== undefined && (ROLES as readonly string[]).includes(opts.target);

  if (isRole) {
    const role = opts.target as RoleName;
    if (opts.clear) {
      delete config.roles[role];
      await writeTeamConfig(paths, config);
      return getUseSummary(opts);
    }
    if (!opts.agent) {
      throw new Error(
        `Missing agent name for role "${role}". Example: rc-team use ${role} codex`
      );
    }
    if (!isKnownAgent(opts.agent, config)) {
      throw new Error(
        `Unknown agent "${opts.agent}". Built-in: claude, codex, copilot, agy.`
      );
    }
    config.roles[role] = {
      agent: opts.agent,
      ...(opts.model ? { model: opts.model } : {})
    };
  } else {
    const nextAgent = opts.target ?? opts.agent!;
    if (!isKnownAgent(nextAgent, config)) {
      throw new Error(
        `Unknown agent "${nextAgent}". Built-in: claude, codex, copilot, agy.`
      );
    }
    config.agent = nextAgent;
    if (opts.model) {
      config.model = opts.model;
    }
  }

  await writeTeamConfig(paths, config);
  return getUseSummary(opts);
}
