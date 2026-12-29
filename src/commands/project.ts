import path from 'node:path';
import type {
  AutonomyLevel,
  ForgeKind,
  ProjectEntry,
  TrackerKind
} from '../core/config-schema.js';
import {
  readProjectsConfig,
  writeProjectsConfig
} from '../core/config-store.js';
import { getTeamPaths } from '../core/paths.js';

export async function addProject(opts: {
  home?: string;
  projectPath: string;
  name?: string;
  tracker?: TrackerKind;
  trackerRef?: string;
  forge?: ForgeKind;
  autonomy?: AutonomyLevel;
  skills?: string[];
}): Promise<{ slug: string; entry: ProjectEntry }> {
  const paths = getTeamPaths(opts.home);
  const config = await readProjectsConfig(paths);
  const absPath = path.resolve(opts.projectPath);
  const slug = (opts.name ?? path.basename(absPath))
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '-');

  const entry: ProjectEntry = {
    path: absPath,
    tracker: opts.tracker ?? 'github',
    ...(opts.trackerRef ? { tracker_ref: opts.trackerRef } : {}),
    forge: opts.forge ?? 'github',
    access: 'read-only',
    autonomy: opts.autonomy ?? 'balanced',
    skills: opts.skills ?? []
  };

  config.projects[slug] = entry;
  await writeProjectsConfig(paths, config);
  return { slug, entry };
}

export async function listProjects(
  opts: { home?: string } = {}
): Promise<Record<string, ProjectEntry>> {
  const paths = getTeamPaths(opts.home);
  const config = await readProjectsConfig(paths);
  return config.projects;
}

export async function removeProject(opts: {
  home?: string;
  name: string;
}): Promise<boolean> {
  const paths = getTeamPaths(opts.home);
  const config = await readProjectsConfig(paths);
  if (!config.projects[opts.name]) {
    return false;
  }
  delete config.projects[opts.name];
  await writeProjectsConfig(paths, config);
  return true;
}
