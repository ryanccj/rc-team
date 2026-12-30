import { z } from 'zod';

export const BUILTIN_AGENTS = ['claude', 'codex', 'copilot', 'agy'] as const;
export type BuiltinAgent = (typeof BUILTIN_AGENTS)[number];

export const ROLES = ['pm', 'tm', 'qa', 'dev', 'ds'] as const;
export type RoleName = (typeof ROLES)[number];

export const WORKER_ROLES = ['qa', 'dev', 'ds'] as const;
export type WorkerRole = (typeof WORKER_ROLES)[number];

export const ITEM_STATUSES = [
  'backlog',
  'todo',
  'in_progress',
  'blocked',
  'done'
] as const;
export type ItemStatus = (typeof ITEM_STATUSES)[number];

export const ITEM_STAGES = [
  'none',
  'explore',
  'plan',
  'gate',
  'research',
  'apply',
  'review',
  'pr',
  'archive'
] as const;
export type ItemStage = (typeof ITEM_STAGES)[number];

export const TASK_STAGES = [
  'explore',
  'plan',
  'gate',
  'research',
  'apply',
  'review',
  'pr'
] as const;
export type TaskStage = (typeof TASK_STAGES)[number];

export const TASK_STATUSES = ['pending', 'claimed', 'done', 'failed'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const PRIORITIES = ['urgent', 'high', 'medium', 'low'] as const;
export type Priority = (typeof PRIORITIES)[number];

export const TRACKERS = ['linear', 'jira', 'github', 'gitlab', 'none'] as const;
export type TrackerKind = (typeof TRACKERS)[number];

export const FORGES = ['github', 'gitlab', 'none'] as const;
export type ForgeKind = (typeof FORGES)[number];

export const AUTONOMY_LEVELS = ['conservative', 'balanced', 'autonomous'] as const;
export type AutonomyLevel = (typeof AUTONOMY_LEVELS)[number];

export const GATE_DECISIONS = ['allow', 'ask'] as const;
export type GateDecision = (typeof GATE_DECISIONS)[number];

export const EXTERNAL_ACTIONS = [
  'comment',
  'sync',
  'merge',
  'email',
  'gpu'
] as const;
export type ExternalAction = (typeof EXTERNAL_ACTIONS)[number];

export const RoleAgentOverrideSchema = z.object({
  agent: z.string().min(1).optional(),
  model: z.string().min(1).optional()
});

export const CustomAgentSpecSchema = z.object({
  command: z.string().min(1),
  args: z.array(z.string()).default(() => [])
});

export const LAYOUT_MODES = ['tab', 'split', 'headless'] as const;
export type LayoutMode = (typeof LAYOUT_MODES)[number];

export const TeamConfigSchema = z.object({
  agent: z.string().min(1).default('claude'),
  model: z.string().min(1).optional(),
  herdr: z.string().min(1).default('hc'),
  layout: z.enum(LAYOUT_MODES).default('tab'),
  max_workers: z.number().int().min(1).max(16).default(3),
  roles: z
    .partialRecord(z.enum(ROLES), RoleAgentOverrideSchema)
    .default(() => ({})),
  agents: z.record(z.string().min(1), CustomAgentSpecSchema).default(() => ({}))
});
export type TeamConfig = z.infer<typeof TeamConfigSchema>;

export const ProjectEntrySchema = z.object({
  path: z.string().min(1),
  tracker: z.enum(TRACKERS).default('github'),
  tracker_ref: z.string().optional(),
  forge: z.enum(FORGES).default('github'),
  access: z.enum(['read-only', 'read-write']).default('read-only'),
  autonomy: z.enum(AUTONOMY_LEVELS).default('balanced'),
  skills: z.array(z.string().min(1)).default(() => [])
});
export type ProjectEntry = z.infer<typeof ProjectEntrySchema>;

export const ProjectsConfigSchema = z.object({
  projects: z.record(z.string().min(1), ProjectEntrySchema).default(() => ({}))
});
export type ProjectsConfig = z.infer<typeof ProjectsConfigSchema>;

export const NodeEntrySchema = z.object({
  transport: z.enum(['local', 'ssh']).default('local'),
  host: z.string().min(1).optional(),
  caps: z.array(z.string().min(1)).default(() => ['cpu', 'git']),
  herdr: z.string().min(1).default('hc'),
  workdir: z.string().min(1).optional(),
  max_jobs: z.number().int().min(1).max(32).optional()
});
export type NodeEntry = z.infer<typeof NodeEntrySchema>;

export const NodesConfigSchema = z.object({
  nodes: z.record(z.string().min(1), NodeEntrySchema).default(() => ({
    local: {
      transport: 'local' as const,
      caps: ['cpu', 'git'],
      herdr: 'hc'
    }
  }))
});
export type NodesConfig = z.infer<typeof NodesConfigSchema>;

export const GatesPolicySchema = z.object({
  engineering: z
    .object({
      require_lint: z.boolean().default(true),
      max_files: z.number().int().min(1).default(15),
      sensitive: z
        .array(z.string().min(1))
        .default(() => ['migrations/**', 'k8s/**', 'infra/**', '**/auth/**', '**/.env*']),
      block_breaking: z.boolean().default(true),
      block_deps: z.boolean().default(true)
    })
    .prefault({}),
  external: z
    .object({
      comment: z.enum(GATE_DECISIONS).default('ask'),
      sync: z.enum(GATE_DECISIONS).default('allow'),
      merge: z.enum(GATE_DECISIONS).default('ask'),
      email: z.enum(GATE_DECISIONS).default('ask'),
      gpu: z.enum(GATE_DECISIONS).default('ask')
    })
    .prefault({})
});
export type GatesPolicy = z.infer<typeof GatesPolicySchema>;

export const DEFAULT_AGENT_COMMANDS: Record<
  BuiltinAgent,
  { command: string; args: string[] }
> = {
  claude: { command: 'claude', args: [] },
  codex: { command: 'codex', args: [] },
  copilot: { command: 'copilot', args: [] },
  agy: { command: 'agy', args: [] }
};
