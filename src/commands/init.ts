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
import { getTeamPaths, type TeamPaths } from '../core/paths.js';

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

async function lstatExists(target: string): Promise<boolean> {
  try {
    await fs.lstat(target);
    return true;
  } catch {
    return false;
  }
}

export async function ensureHarnessInstructionLinks(
  paths: TeamPaths
): Promise<{ created: string[]; skipped: string[] }> {
  const created: string[] = [];
  const skipped: string[] = [];
  const links: Array<{ linkPath: string; target: string }> = [
    { linkPath: paths.claudeMd, target: 'AGENTS.md' },
    { linkPath: paths.copilotInstructions, target: path.join('..', 'AGENTS.md') }
  ];

  for (const spec of links) {
    if (await lstatExists(spec.linkPath)) {
      skipped.push(spec.linkPath);
      continue;
    }
    await fs.mkdir(path.dirname(spec.linkPath), { recursive: true });
    await fs.symlink(spec.target, spec.linkPath);
    created.push(spec.linkPath);
  }
  return { created, skipped };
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

  const agentsSrc = path.join(pkgRoot, 'templates', 'AGENTS.md');
  const agentsContent = await fs.readFile(agentsSrc, 'utf8');
  const agentsHash = sha256Text(agentsContent);
  if (await fileExists(paths.agentsMd)) {
    skipped.push(paths.agentsMd);
  } else {
    await fs.writeFile(paths.agentsMd, agentsContent, 'utf8');
    created.push(paths.agentsMd);
  }

  const linkRes = await ensureHarnessInstructionLinks(paths);
  created.push(...linkRes.created);
  skipped.push(...linkRes.skipped);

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
    agentsMd: agentsHash,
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
