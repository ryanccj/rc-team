import { describe, expect, it } from 'vitest';
import { GatesPolicySchema } from '../src/core/config-schema.js';
import {
  evaluateEngineeringGate,
  evaluateExternalAction,
  matchGlob
} from '../src/core/gate-engine.js';

describe('Gate Policy Engine', () => {
  const defaultPolicy = GatesPolicySchema.parse({});

  it('matches sensitive path globs accurately', () => {
    expect(matchGlob('migrations/001_init.sql', 'migrations/**')).toBe(true);
    expect(matchGlob('src/api/auth/jwt.ts', '**/auth/**')).toBe(true);
    expect(matchGlob('.env.production', '**/.env*')).toBe(true);
    expect(matchGlob('src/utils/format.ts', '**/auth/**')).toBe(false);
  });

  it('returns allow when all engineering checks pass under balanced autonomy', () => {
    const res = evaluateEngineeringGate(defaultPolicy, {
      verdict: 'APPROVE',
      lintPassed: true,
      files: ['src/batcher.ts', 'tests/batcher.test.ts'],
      breaking: false,
      newDeps: false,
      autonomy: 'balanced'
    });
    expect(res.decision).toBe('allow');
    expect(res.reasons).toEqual([]);
  });

  it('returns ask when sensitive paths, lint failures, or conservative autonomy apply', () => {
    const sensitive = evaluateEngineeringGate(defaultPolicy, {
      verdict: 'APPROVE',
      lintPassed: true,
      files: ['migrations/2026_add_index.sql']
    });
    expect(sensitive.decision).toBe('ask');
    expect(sensitive.reasons.join(' ')).toContain('sensitive');

    const conservative = evaluateEngineeringGate(defaultPolicy, {
      verdict: 'APPROVE',
      lintPassed: true,
      files: ['src/index.ts'],
      autonomy: 'conservative'
    });
    expect(conservative.decision).toBe('ask');

    const badLint = evaluateEngineeringGate(defaultPolicy, {
      verdict: 'REVISE',
      lintPassed: false,
      files: ['src/index.ts'],
      breaking: true,
      newDeps: true
    });
    expect(badLint.decision).toBe('ask');
    expect(badLint.reasons.length).toBeGreaterThanOrEqual(4);
  });

  it('evaluates external actions according to policy and autonomy', () => {
    expect(evaluateExternalAction(defaultPolicy, 'sync').decision).toBe('allow');
    expect(evaluateExternalAction(defaultPolicy, 'comment').decision).toBe('ask');
    expect(evaluateExternalAction(defaultPolicy, 'merge').decision).toBe('ask');
    expect(
      evaluateExternalAction(defaultPolicy, 'sync', 'conservative').decision
    ).toBe('ask');
  });
});
