import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fileExists } from './config-store.js';

export interface RoleManifest {
  version: string;
  agentsMd?: string;
  roles: Record<string, string>;
}

export function getPackageRoot(): string {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(currentDir, '..', '..');
}

export async function getPackageVersion(): Promise<string> {
  const pkgPath = path.join(getPackageRoot(), 'package.json');
  const raw = JSON.parse(await fs.readFile(pkgPath, 'utf8')) as { version?: string };
  return raw.version ?? '0.0.0';
}

export function sha256Text(content: string): string {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

export async function readManifest(manifestPath: string): Promise<RoleManifest | null> {
  if (!(await fileExists(manifestPath))) {
    return null;
  }
  const raw = await fs.readFile(manifestPath, 'utf8');
  const parsed = JSON.parse(raw) as Partial<RoleManifest>;
  if (!parsed || typeof parsed !== 'object' || !parsed.roles) {
    return null;
  }
  return {
    version: typeof parsed.version === 'string' ? parsed.version : '0.0.0',
    ...(typeof parsed.agentsMd === 'string' ? { agentsMd: parsed.agentsMd } : {}),
    roles: parsed.roles
  };
}

export async function writeManifest(
  manifestPath: string,
  manifest: RoleManifest
): Promise<void> {
  await fs.mkdir(path.dirname(manifestPath), { recursive: true });
  await fs.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
}
