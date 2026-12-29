import fs from 'node:fs/promises';
import path from 'node:path';
import { ROLES } from '../core/config-schema.js';
import { fileExists, writeProjectsConfig } from '../core/config-store.js';
import { TeamLedger } from '../core/ledger.js';
import {
  getPackageRoot,
  getPackageVersion,
  sha256Text,
  writeManifest
} from '../core/manifest.js';
import { getTeamPaths } from '../core/paths.js';

export interface InitResult {
  home: string;
  created: string[];
  skipped: string[];
}

async function copyIfMissing(
  src: string,
  dest: string,
  created: string[],
  skipped: string[]
): Promise<void> {
  if (await fileExists(dest)) {
    skipped.push(dest);
    return;
  }
  await fs.mkdir(path.dirname(dest), { recursive: true });
  await fs.copyFile(src, dest);
  created.push(dest);
}

export async function runInit(opts: { home?: string } = {}): Promise<InitResult> {
  const paths = getTeamPaths(opts.home);
  const pkgRoot = getPackageRoot();
  const created: string[] = [];
  const skipped: string[] = [];

  for (const dir of [
    paths.home,
    paths.rolesDir,
    paths.adaptersDir,
    paths.memoryDir,
    paths.inboxDir
  ]) {
    await fs.mkdir(dir, { recursive: true });
  }

  await copyIfMissing(
    path.join(pkgRoot, 'templates', 'config.example.yaml'),
    paths.config,
    created,
    skipped
  );
  await copyIfMissing(
    path.join(pkgRoot, 'templates', 'nodes.example.yaml'),
    paths.nodes,
    created,
    skipped
  );
  await copyIfMissing(
    path.join(pkgRoot, 'templates', 'gates.example.yaml'),
    paths.gates,
    created,
    skipped
  );

  if (!(await fileExists(paths.projects))) {
    await writeProjectsConfig(paths, { projects: {} });
    created.push(paths.projects);
  } else {
    skipped.push(paths.projects);
  }

  const roleHashes: Record<string, string> = {};
  for (const role of ROLES) {
    const fileName = `${role}.md`;
    const src = path.join(pkgRoot, 'templates', 'roles', fileName);
    const dest = path.join(paths.rolesDir, fileName);
    const templateContent = await fs.readFile(src, 'utf8');
    roleHashes[fileName] = sha256Text(templateContent);

    if (await fileExists(dest)) {
      skipped.push(dest);
    } else {
      await fs.writeFile(dest, templateContent, 'utf8');
      created.push(dest);
    }
  }

  await writeManifest(paths.manifest, {
    version: await getPackageVersion(),
    roles: roleHashes
  });

  const dbExisted = await fileExists(paths.ledgerDb);
  const ledger = new TeamLedger(paths.ledgerDb, paths.ledgerJsonl);
  ledger.exportJsonl();
  ledger.close();
  if (dbExisted) {
    skipped.push(paths.ledgerDb);
  } else {
    created.push(paths.ledgerDb);
  }

  return { home: paths.home, created, skipped };
}
