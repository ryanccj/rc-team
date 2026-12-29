import type { NodeEntry } from '../core/config-schema.js';
import { readNodesConfig, writeNodesConfig } from '../core/config-store.js';
import { getTeamPaths } from '../core/paths.js';

export async function addNode(opts: {
  home?: string;
  name: string;
  ssh?: string;
  caps?: string[];
  herdr?: string;
  workdir?: string;
  maxJobs?: number;
}): Promise<{ name: string; entry: NodeEntry }> {
  const paths = getTeamPaths(opts.home);
  const config = await readNodesConfig(paths);

  const entry: NodeEntry = {
    transport: opts.ssh ? 'ssh' : 'local',
    ...(opts.ssh ? { host: opts.ssh } : {}),
    caps: opts.caps && opts.caps.length > 0 ? opts.caps : ['cpu', 'git'],
    herdr: opts.herdr ?? 'hc',
    ...(opts.workdir ? { workdir: opts.workdir } : {}),
    ...(opts.maxJobs !== undefined ? { max_jobs: opts.maxJobs } : {})
  };

  config.nodes[opts.name] = entry;
  await writeNodesConfig(paths, config);
  return { name: opts.name, entry };
}

export async function listNodes(
  opts: { home?: string } = {}
): Promise<Record<string, NodeEntry>> {
  const paths = getTeamPaths(opts.home);
  const config = await readNodesConfig(paths);
  return config.nodes;
}

export async function removeNode(opts: {
  home?: string;
  name: string;
}): Promise<boolean> {
  const paths = getTeamPaths(opts.home);
  const config = await readNodesConfig(paths);
  if (!config.nodes[opts.name]) {
    return false;
  }
  delete config.nodes[opts.name];
  await writeNodesConfig(paths, config);
  return true;
}
