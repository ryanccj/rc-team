import type {
  AutonomyLevel,
  ExternalAction,
  GateDecision,
  GatesPolicy
} from './config-schema.js';

export type GateVerdict = 'APPROVE' | 'REVISE' | 'BLOCK';

export interface EngineeringGateInput {
  verdict: GateVerdict;
  lintPassed: boolean;
  files: string[];
  breaking?: boolean;
  newDeps?: boolean;
  autonomy?: AutonomyLevel;
}

export interface GateEvaluation {
  decision: GateDecision;
  reasons: string[];
}

function globToRegExp(pattern: string): RegExp {
  const normalized = pattern.replace(/\\/g, '/').replace(/^\/+/, '');
  let re = '^';
  let i = 0;
  while (i < normalized.length) {
    const ch = normalized[i]!;
    if (ch === '*') {
      if (normalized[i + 1] === '*') {
        if (normalized[i + 2] === '/') {
          re += '(?:.*/)?';
          i += 3;
          continue;
        }
        re += '.*';
        i += 2;
        continue;
      }
      re += '[^/]*';
      i += 1;
      continue;
    }
    if (ch === '?') {
      re += '[^/]';
      i += 1;
      continue;
    }
    if ('^$+?.()|[]{}'.includes(ch)) {
      re += `\\${ch}`;
    } else {
      re += ch;
    }
    i += 1;
  }
  re += '$';
  return new RegExp(re);
}

export function matchGlob(filePath: string, pattern: string): boolean {
  const normalized = filePath.replace(/\\/g, '/').replace(/^\.\//, '');
  return globToRegExp(pattern).test(normalized);
}

export function evaluateEngineeringGate(
  policy: GatesPolicy,
  input: EngineeringGateInput
): GateEvaluation {
  const reasons: string[] = [];
  const rules = policy.engineering;
  const autonomy = input.autonomy ?? 'balanced';

  if (autonomy === 'conservative') {
    reasons.push('Project autonomy is set to "conservative" (human approval required).');
  }

  if (input.verdict !== 'APPROVE') {
    reasons.push(`QA gate verdict is "${input.verdict}" (must be "APPROVE").`);
  }

  if (rules.require_lint && !input.lintPassed) {
    reasons.push('rc lint did not pass.');
  }

  if (input.files.length > rules.max_files) {
    reasons.push(
      `Changed file count (${input.files.length}) exceeds max_files (${rules.max_files}).`
    );
  }

  if (rules.block_breaking && input.breaking) {
    reasons.push('Change includes a breaking change.');
  }

  if (rules.block_deps && input.newDeps) {
    reasons.push('Change adds new external dependencies.');
  }

  const matchedSensitive: string[] = [];
  for (const file of input.files) {
    for (const pattern of rules.sensitive) {
      if (matchGlob(file, pattern)) {
        matchedSensitive.push(`${file} (matches ${pattern})`);
        break;
      }
    }
  }
  if (matchedSensitive.length > 0) {
    reasons.push(`Touches sensitive paths: ${matchedSensitive.join(', ')}.`);
  }

  return {
    decision: reasons.length === 0 ? 'allow' : 'ask',
    reasons
  };
}

export function evaluateExternalAction(
  policy: GatesPolicy,
  action: ExternalAction,
  autonomy: AutonomyLevel = 'balanced'
): GateEvaluation {
  if (autonomy === 'conservative') {
    return {
      decision: 'ask',
      reasons: [
        `Project autonomy is "conservative"; external action "${action}" requires human approval.`
      ]
    };
  }
  const decision = policy.external[action];
  return {
    decision,
    reasons:
      decision === 'allow'
        ? []
        : [`Policy gates.yaml marks external action "${action}" as "ask".`]
  };
}
