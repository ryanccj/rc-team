import fs from 'node:fs/promises';
import path from 'node:path';
import { ROLES } from '../core/config-schema.js';
import { fileExists } from '../core/config-store.js';
import {
  getPackageRoot,
  getPackageVersion,
  readManifest,
  sha256Text,
  writeManifest
} from '../core/manifest.js';
import { getTeamPaths } from '../core/paths.js';
import { ensureHarnessInstructionLinks } from './init.js';

export interface UpdateResult {
  updated: string[];
  protected: string[];
  unchanged: string[];
}

export async function runUpdate(
  opts: { home?: string; dryRun?: boolean; force?: boolean } = {}
): Promise<UpdateResult> {
  const paths = getTeamPaths(opts.home);
  const pkgRoot = getPackageRoot();
  const prevManifest = await readManifest(paths.manifest);
  const nextHashes: Record<string, string> = { ...(prevManifest?.roles ?? {}) };
  let nextAgentsHash = prevManifest?.agentsMd;

  const updated: string[] = [];
  const protectedFiles: string[] = [];
  const unchanged: string[] = [];

  // 1. Update ~/.team/AGENTS.md safely
  const agentsSrc = path.join(pkgRoot, 'templates', 'AGENTS.md');
  const agentsTemplate = await fs.readFile(agentsSrc, 'utf8');
  const agentsTemplateHash = sha256Text(agentsTemplate);

  if (!(await fileExists(paths.agentsMd))) {
    if (!opts.dryRun) {
      await fs.mkdir(paths.home, { recursive: true });
      await fs.writeFile(paths.agentsMd, agentsTemplate, 'utf8');
    }
    updated.push('AGENTS.md');
    nextAgentsHash = agentsTemplateHash;
  } else {
    const currentAgents = await fs.readFile(paths.agentsMd, 'utf8');
    const currentHash = sha256Text(currentAgents);
    if (currentHash === agentsTemplateHash) {
      unchanged.push('AGENTS.md');
      nextAgentsHash = agentsTemplateHash;
    } else if (
      prevManifest?.agentsMd !== undefined &&
      currentHash !== prevManifest.agentsMd &&
      !opts.force
    ) {
      protectedFiles.push('AGENTS.md');
    } else {
      if (!opts.dryRun) {
        await fs.writeFile(paths.agentsMd, agentsTemplate, 'utf8');
      }
      updated.push('AGENTS.md');
      nextAgentsHash = agentsTemplateHash;
    }
  }

  if (!opts.dryRun) {
    await ensureHarnessInstructionLinks(paths);
  }

  // 2. Update built-in role templates safely
  for (const role of ROLES) {
    const fileName = `${role}.md`;
    const src = path.join(pkgRoot, 'templates', 'roles', fileName);
    const dest = path.join(paths.rolesDir, fileName);
    const templateContent = await fs.readFile(src, 'utf8');
    const templateHash = sha256Text(templateContent);

    if (!(await fileExists(dest))) {
      if (!opts.dryRun) {
        await fs.mkdir(paths.rolesDir, { recursive: true });
        await fs.writeFile(dest, templateContent, 'utf8');
      }
      updated.push(fileName);
      nextHashes[fileName] = templateHash;
      continue;
    }

    const currentContent = await fs.readFile(dest, 'utf8');
    const currentHash = sha256Text(currentContent);
    if (currentHash === templateHash) {
      unchanged.push(fileName);
      nextHashes[fileName] = templateHash;
      continue;
    }

    const trackedHash = prevManifest?.roles[fileName];
    const isModifiedByUser = trackedHash !== undefined && currentHash !== trackedHash;
    if (isModifiedByUser && !opts.force) {
      protectedFiles.push(fileName);
      continue;
    }

    if (!opts.dryRun) {
      await fs.writeFile(dest, templateContent, 'utf8');
    }
    updated.push(fileName);
    nextHashes[fileName] = templateHash;
  }

  if (!opts.dryRun) {
    await writeManifest(paths.manifest, {
      version: await getPackageVersion(),
      ...(nextAgentsHash ? { agentsMd: nextAgentsHash } : {}),
      roles: nextHashes
    });
  }

  return { updated, protected: protectedFiles, unchanged };
}
