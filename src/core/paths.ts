import os from 'node:os';
import path from 'node:path';
import type { ProjectsConfig } from './config-schema.js';

export interface TeamPaths {
  home: string;
  config: string;
  projects: string;
  nodes: string;
  gates: string;
  agentsMd: string;
  claudeMd: string;
  copilotInstructions: string;
  rolesDir: string;
  adaptersDir: string;
  memoryDir: string;
  inboxDir: string;
  ledgerDb: string;
  ledgerJsonl: string;
  manifest: string;
}

export function resolveTeamHome(explicitHome?: string): string {
  const raw = explicitHome ?? process.env['RC_TEAM_HOME'];
  if (raw && raw.trim().length > 0) {
    return path.resolve(raw.trim());
  }
  return path.join(os.homedir(), '.team');
}

export function getTeamPaths(explicitHome?: string): TeamPaths {
  const home = resolveTeamHome(explicitHome);
  return {
    home,
    config: path.join(home, 'config.yaml'),
    projects: path.join(home, 'projects.yaml'),
    nodes: path.join(home, 'nodes.yaml'),
    gates: path.join(home, 'gates.yaml'),
    agentsMd: path.join(home, 'AGENTS.md'),
    claudeMd: path.join(home, 'CLAUDE.md'),
    copilotInstructions: path.join(home, '.github', 'copilot-instructions.md'),
    rolesDir: path.join(home, 'roles'),
    adaptersDir: path.join(home, 'adapters'),
    memoryDir: path.join(home, 'memory'),
    inboxDir: path.join(home, 'inbox'),
    ledgerDb: path.join(home, 'ledger.db'),
    ledgerJsonl: path.join(home, 'ledger.jsonl'),
    manifest: path.join(home, '.rc-team-manifest.json')
  };
}

export function assertProjectAllowed(
  projectSlug: string,
  projects: ProjectsConfig
): { slug: string; path: string } {
  const entry = projects.projects[projectSlug];
  if (!entry) {
    throw new Error(
      `Project "${projectSlug}" is not registered in projects.yaml. Run "rc-team project add <path>" first.`
    );
  }
  return {
    slug: projectSlug,
    path: path.resolve(entry.path)
  };
}

export function assertPathWithinRegisteredProject(
  targetPath: string,
  projects: ProjectsConfig
): string {
  const absTarget = path.resolve(targetPath);
  for (const [slug, entry] of Object.entries(projects.projects)) {
    const absRoot = path.resolve(entry.path);
    const rel = path.relative(absRoot, absTarget);
    if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) {
      return slug;
    }
  }
  throw new Error(
    `Path "${absTarget}" is outside all registered projects in projects.yaml.`
  );
}
