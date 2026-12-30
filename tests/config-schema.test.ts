import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  GatesPolicySchema,
  NodesConfigSchema,
  TeamConfigSchema
} from '../src/core/config-schema.js';
import { readYamlFile } from '../src/core/config-store.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('Config Schemas (Zod v4)', () => {
  it('hydrates TeamConfig defaults and supports partial role overrides', () => {
    const empty = TeamConfigSchema.parse({});
    expect(empty.agent).toBe('claude');
    expect(empty.layout).toBe('tab');
    expect(empty.roles).toEqual({});
    expect(empty.agents).toEqual({});

    const partial = TeamConfigSchema.parse({
      roles: {
        dev: { agent: 'codex', model: 'o3' }
      }
    });
    expect(partial.roles.dev).toEqual({ agent: 'codex', model: 'o3' });
    expect(partial.roles.pm).toBeUndefined();

    // Ensure default objects are not shared across parses
    empty.roles.pm = { agent: 'copilot' };
    expect(TeamConfigSchema.parse({}).roles).toEqual({});
  });

  it('rejects unknown role keys in TeamConfigSchema', () => {
    const invalid = TeamConfigSchema.safeParse({
      roles: {
        unknown_role: { agent: 'codex' }
      }
    });
    expect(invalid.success).toBe(false);
  });

  it('hydrates nested GatesPolicy defaults via prefault without sharing mutable arrays', () => {
    const defaults = GatesPolicySchema.parse({});
    expect(defaults.engineering.require_lint).toBe(true);
    expect(defaults.engineering.max_files).toBe(15);
    expect(defaults.engineering.sensitive).toContain('migrations/**');
    expect(defaults.external.sync).toBe('allow');
    expect(defaults.external.merge).toBe('ask');

    const partial = GatesPolicySchema.parse({
      engineering: { max_files: 5 }
    });
    expect(partial.engineering.max_files).toBe(5);
    expect(partial.engineering.require_lint).toBe(true);
    expect(partial.external.comment).toBe('ask');

    defaults.engineering.sensitive.push('custom/**');
    expect(GatesPolicySchema.parse({}).engineering.sensitive).not.toContain('custom/**');
  });

  it('hydrates NodesConfig local defaults without sharing mutable state', () => {
    const first = NodesConfigSchema.parse({});
    expect(first.nodes.local).toEqual({
      transport: 'local',
      caps: ['cpu', 'git'],
      herdr: 'hc'
    });

    first.nodes.local!.caps.push('gpu');
    expect(NodesConfigSchema.parse({}).nodes.local?.caps).toEqual(['cpu', 'git']);
  });

  it('formats readable issue paths when readYamlFile encounters invalid YAML', async () => {
    const dir = await makeTempDir('rc-team-schema-');
    const file = path.join(dir, 'config.yaml');
    await fs.writeFile(file, 'max_workers: 999\n', 'utf8');

    await expect(
      readYamlFile(file, TeamConfigSchema, () => TeamConfigSchema.parse({}))
    ).rejects.toThrow(/Invalid YAML in .*config\.yaml: max_workers:/);
  });
});
