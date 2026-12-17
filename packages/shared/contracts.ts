import { z } from 'zod';

export const RunStatusSchema = z.enum([
  'idle',
  'mapping',
  'attacking',
  'verifying',
  'patching',
  'completed',
  'failed',
]);
export type RunStatus = z.infer<typeof RunStatusSchema>;

export const FindingSeveritySchema = z.enum(['critical', 'high', 'medium', 'low']);
export type FindingSeverity = z.infer<typeof FindingSeveritySchema>;

export const FindingStatusSchema = z.enum([
  'probing',
  'unconfirmed',
  'confirmed',
  'patch_pending',
  'patching',
  'verified',
  'rolled_back',
]);
export type FindingStatus = z.infer<typeof FindingStatusSchema>;

export const InvariantStateSchema = z.enum(['intact', 'probing', 'sheared', 'sealed', 'unconfirmed']);
export type InvariantState = z.infer<typeof InvariantStateSchema>;

export const InvariantTickSchema = z.object({
  id: z.string(),
  runId: z.string(),
  invariantId: z.string(),
  timestampMs: z.number(),
  offsetRatio: z.number().min(0).max(1),
  method: z.string(),
  path: z.string(),
  statusCode: z.number(),
  latencyMs: z.number(),
  outcome: z.enum(['ok', 'violation', 'blocked', 'probe']),
  label: z.string().optional(),
});
export type InvariantTick = z.infer<typeof InvariantTickSchema>;

export const InvariantLineSchema = z.object({
  id: z.string(),
  runId: z.string(),
  vulnId: z.string(),
  statement: z.string(),
  state: InvariantStateSchema,
  shearTickRatio: z.number().nullable(),
  seamTickRatio: z.number().nullable(),
  violationCount: z.number(),
  totalRequests: z.number(),
  avgLatencyMs: z.number().nullable(),
});
export type InvariantLine = z.infer<typeof InvariantLineSchema>;

export const DbDiffRowSchema = z.object({
  table: z.string(),
  key: z.string(),
  before: z.record(z.string(), z.unknown()).nullable(),
  after: z.record(z.string(), z.unknown()).nullable(),
});
export type DbDiffRow = z.infer<typeof DbDiffRowSchema>;

export const WaterfallEntrySchema = z.object({
  id: z.string(),
  method: z.string(),
  url: z.string(),
  status: z.number(),
  startOffsetMs: z.number(),
  durationMs: z.number(),
  requestHeaders: z.record(z.string(), z.string()),
  responsePreview: z.string(),
  actor: z.string(),
});
export type WaterfallEntry = z.infer<typeof WaterfallEntrySchema>;

export const PatchProposalSchema = z.object({
  filePath: z.string(),
  reason: z.string(),
  unifiedDiff: z.string(),
  originalSnippet: z.string(),
  patchedSnippet: z.string(),
  regressionTestCode: z.string(),
  model: z.string(),
  tokensUsed: z.number().nullable(),
  inputTokens: z.number().nullable().optional(),
  outputTokens: z.number().nullable().optional(),
  rawResponse: z.string().optional(),
  generationLatencyMs: z.number(),
});
export type PatchProposal = z.infer<typeof PatchProposalSchema>;

export const ReAttackCheckSchema = z.object({
  exploitBlocked: z.boolean(),
  exploitDetails: z.string(),
  legitimateUsePassed: z.boolean(),
  legitimateDetails: z.string(),
  patchDurationMs: z.number(),
  worktreePath: z.string().nullable(),
  rolledBack: z.boolean(),
});
export type ReAttackCheck = z.infer<typeof ReAttackCheckSchema>;

export const FindingSchema = z.object({
  id: z.string(),
  runId: z.string(),
  vulnId: z.string(),
  invariantId: z.string(),
  title: z.string(),
  summary: z.string(),
  severity: FindingSeveritySchema,
  status: FindingStatusSchema,
  attempts: z.number(),
  successes: z.number(),
  verifiedTwoOfTwo: z.boolean(),
  latencyMs: z.number().nullable(),
  patchTimeMs: z.number().nullable(),
  dbDiff: z.array(DbDiffRowSchema),
  waterfall: z.array(WaterfallEntrySchema),
  domSnapshot: z.string().nullable(),
  reproScript: z.string().nullable(),
  evidenceDir: z.string().nullable(),
  patchProposal: PatchProposalSchema.nullable(),
  reAttackCheck: ReAttackCheckSchema.nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Finding = z.infer<typeof FindingSchema>;

export const StateNodeSchema = z.object({
  id: z.string(),
  runId: z.string(),
  route: z.string(),
  authContext: z.string(),
  simhashHex: z.string(),
  title: z.string(),
  roleCount: z.number(),
  interactiveCount: z.number(),
  layer: z.number(),
  orderIndex: z.number(),
  discoveredAt: z.string(),
});
export type StateNode = z.infer<typeof StateNodeSchema>;

export const StateEdgeSchema = z.object({
  id: z.string(),
  runId: z.string(),
  fromNodeId: z.string(),
  toNodeId: z.string(),
  actionLabel: z.string(),
  method: z.string(),
  statusCode: z.number(),
  latencyMs: z.number(),
});
export type StateEdge = z.infer<typeof StateEdgeSchema>;

export const ReplayFrameSchema = z.object({
  id: z.string(),
  runId: z.string(),
  seq: z.number(),
  timestamp: z.string(),
  route: z.string(),
  actor: z.string(),
  action: z.string(),
  method: z.string(),
  path: z.string(),
  statusCode: z.number(),
  latencyMs: z.number(),
  domSummary: z.string(),
  dbSnapshot: z.record(z.string(), z.unknown()),
});
export type ReplayFrame = z.infer<typeof ReplayFrameSchema>;

export const LlmLogSchema = z.object({
  id: z.string(),
  runId: z.string(),
  actor: z.string(),
  model: z.string(),
  promptPreview: z.string(),
  responsePreview: z.string(),
  inputTokens: z.number().nullable(),
  outputTokens: z.number().nullable(),
  latencyMs: z.number(),
  createdAt: z.string(),
});
export type LlmLog = z.infer<typeof LlmLogSchema>;

export const TelemetryEventSchema = z.object({
  seq: z.number(),
  runId: z.string(),
  type: z.enum([
    'run:started',
    'run:status',
    'run:completed',
    'run:failed',
    'node:discovered',
    'edge:traversed',
    'invariant:tick',
    'invariant:sheared',
    'invariant:rejoined',
    'finding:updated',
    'replay:frame',
    'llm:logged',
    'patch:proposed',
    'patch:status',
    'remote:triggered',
  ]),
  timestamp: z.string(),
  payload: z.record(z.string(), z.unknown()),
});
export type TelemetryEvent = z.infer<typeof TelemetryEventSchema>;

export const RunSummarySchema = z.object({
  id: z.string(),
  targetUrl: z.string(),
  isSandbox: z.boolean(),
  ownershipVerified: z.boolean(),
  ownershipMethod: z.string(),
  status: RunStatusSchema,
  startedAt: z.string(),
  completedAt: z.string().nullable(),
  totalDurationMs: z.number().nullable(),
  avgLatencyMs: z.number().nullable(),
  errorMessage: z.string().nullable(),
});
export type RunSummary = z.infer<typeof RunSummarySchema>;

export const RunDetailSchema = z.object({
  run: RunSummarySchema,
  invariants: z.array(InvariantLineSchema),
  ticks: z.array(InvariantTickSchema),
  findings: z.array(FindingSchema),
  nodes: z.array(StateNodeSchema),
  edges: z.array(StateEdgeSchema),
  replayFrames: z.array(ReplayFrameSchema),
  llmLogs: z.array(LlmLogSchema),
  latestSeq: z.number(),
});
export type RunDetail = z.infer<typeof RunDetailSchema>;

export const TargetVerifyResultSchema = z.object({
  targetUrl: z.string(),
  authorized: z.boolean(),
  isSandbox: z.boolean(),
  method: z.enum(['sandbox', 'well-known', 'meta-tag', 'rejected']),
  reason: z.string(),
  checkedAt: z.string(),
});
export type TargetVerifyResult = z.infer<typeof TargetVerifyResultSchema>;

export const RemoteAttackKeySchema = z.enum(['VULN-01', 'VULN-02', 'VULN-03']);
export type RemoteAttackKey = z.infer<typeof RemoteAttackKeySchema>;
