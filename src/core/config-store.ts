import fs from 'node:fs/promises';
import path from 'node:path';
import YAML from 'yaml';
import type { z } from 'zod';
import {
  BUILTIN_AGENTS,
  DEFAULT_AGENT_COMMANDS,
  GatesPolicySchema,
  NodesConfigSchema,
  ProjectsConfigSchema,
  TeamConfigSchema,
  type BuiltinAgent,
  type GatesPolicy,
  type NodesConfig,
  type ProjectsConfig,
  type RoleName,
  type TeamConfig
} from './config-schema.js';
import type { TeamPaths } from './paths.js';

export async function fileExists(target: string): Promise<boolean> {
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
}

export async function readYamlFile<T>(
  filePath: string,
  schema: z.ZodType<T, z.ZodTypeDef, unknown>,
  fallback: () => T
): Promise<T> {
  if (!(await fileExists(filePath))) {
    return fallback();
  }
  const raw = await fs.readFile(filePath, 'utf8');
  const parsed = raw.trim().length === 0 ? {} : (YAML.parse(raw) ?? {});
  const result = schema.safeParse(parsed);
  if (!result.success) {
    const detail = result.error.issues
      .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
      .join('; ');
    throw new Error(`Invalid YAML in ${filePath}: ${detail}`);
  }
  return result.data;
}

export async function writeYamlFile(filePath: string, data: unknown): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const content = YAML.stringify(data, { indent: 2 });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmpPath, content, 'utf8');
  await fs.rename(tmpPath, filePath);
}

export async function readTeamConfig(paths: TeamPaths): Promise<TeamConfig> {
  return readYamlFile(paths.config, TeamConfigSchema, () =>
    TeamConfigSchema.parse({})
  );
}

export async function writeTeamConfig(
  paths: TeamPaths,
  config: TeamConfig
): Promise<void> {
  await writeYamlFile(paths.config, TeamConfigSchema.parse(config));
}

export async function readProjectsConfig(
  paths: TeamPaths
): Promise<ProjectsConfig> {
  return readYamlFile(paths.projects, ProjectsConfigSchema, () =>
    ProjectsConfigSchema.parse({})
  );
}

export async function writeProjectsConfig(
  paths: TeamPaths,
  config: ProjectsConfig
): Promise<void> {
  await writeYamlFile(paths.projects, ProjectsConfigSchema.parse(config));
}

export async function readNodesConfig(paths: TeamPaths): Promise<NodesConfig> {
  return readYamlFile(paths.nodes, NodesConfigSchema, () =>
    NodesConfigSchema.parse({})
  );
}

export async function writeNodesConfig(
  paths: TeamPaths,
  config: NodesConfig
): Promise<void> {
  await writeYamlFile(paths.nodes, NodesConfigSchema.parse(config));
}

export async function readGatesPolicy(paths: TeamPaths): Promise<GatesPolicy> {
  return readYamlFile(paths.gates, GatesPolicySchema, () =>
    GatesPolicySchema.parse({})
  );
}

export async function writeGatesPolicy(
  paths: TeamPaths,
  policy: GatesPolicy
): Promise<void> {
  await writeYamlFile(paths.gates, GatesPolicySchema.parse(policy));
}

export interface ResolvedAgentLaunch {
  agent: string;
  model?: string;
  command: string;
  args: string[];
  source: 'flag' | 'role' | 'global';
}

export function isKnownAgent(name: string, config: TeamConfig): boolean {
  return (
    (BUILTIN_AGENTS as readonly string[]).includes(name) ||
    Object.prototype.hasOwnProperty.call(config.agents, name)
  );
}

export function resolveRoleAgent(
  config: TeamConfig,
  role: RoleName,
  overrideAgent?: string,
  overrideModel?: string
): ResolvedAgentLaunch {
  const roleOverride = config.roles[role];
  const agent = overrideAgent ?? roleOverride?.agent ?? config.agent;
  const model = overrideModel ?? roleOverride?.model ?? config.model;
  const source: ResolvedAgentLaunch['source'] = overrideAgent
    ? 'flag'
    : roleOverride?.agent
      ? 'role'
      : 'global';

  const custom = config.agents[agent];
  if (custom) {
    return {
      agent,
      model,
      command: custom.command,
      args: [...custom.args],
      source
    };
  }

  if ((BUILTIN_AGENTS as readonly string[]).includes(agent)) {
    const preset = DEFAULT_AGENT_COMMANDS[agent as BuiltinAgent];
    return {
      agent,
      model,
      command: preset.command,
      args: [...preset.args],
      source
    };
  }

  throw new Error(
    `Unknown agent "${agent}". Supported built-in agents: ${BUILTIN_AGENTS.join(', ')} (or define custom agents in config.yaml).`
  );
}
