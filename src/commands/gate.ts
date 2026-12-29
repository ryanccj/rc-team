import type { AutonomyLevel, ExternalAction } from '../core/config-schema.js';
import { readGatesPolicy, readProjectsConfig } from '../core/config-store.js';
import {
  evaluateEngineeringGate,
  evaluateExternalAction,
  type GateEvaluation,
  type GateVerdict
} from '../core/gate-engine.js';
import { getTeamPaths } from '../core/paths.js';

export async function runEngineeringGateCheck(opts: {
  home?: string;
  project?: string;
  verdict: GateVerdict;
  lintPassed: boolean;
  files: string[];
  breaking?: boolean;
  newDeps?: boolean;
}): Promise<GateEvaluation> {
  const paths = getTeamPaths(opts.home);
  const policy = await readGatesPolicy(paths);
  let autonomy: AutonomyLevel = 'balanced';
  if (opts.project) {
    const projects = await readProjectsConfig(paths);
    autonomy = projects.projects[opts.project]?.autonomy ?? 'balanced';
  }
  return evaluateEngineeringGate(policy, {
    verdict: opts.verdict,
    lintPassed: opts.lintPassed,
    files: opts.files,
    breaking: opts.breaking,
    newDeps: opts.newDeps,
    autonomy
  });
}

export async function runExternalGateCheck(opts: {
  home?: string;
  project?: string;
  action: ExternalAction;
}): Promise<GateEvaluation> {
  const paths = getTeamPaths(opts.home);
  const policy = await readGatesPolicy(paths);
  let autonomy: AutonomyLevel = 'balanced';
  if (opts.project) {
    const projects = await readProjectsConfig(paths);
    autonomy = projects.projects[opts.project]?.autonomy ?? 'balanced';
  }
  return evaluateExternalAction(policy, opts.action, autonomy);
}
