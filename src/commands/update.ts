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

  const updated: string[] = [];
  const protectedFiles: string[] = [];
  const unchanged: string[] = [];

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
      roles: nextHashes
    });
  }

  return { updated, protected: protectedFiles, unchanged };
}
