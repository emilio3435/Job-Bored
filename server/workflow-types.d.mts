export type JobKind = "research" | "draft" | "form" | "audit";
export type JobStatus = "queued" | "running" | "complete" | "blocked" | "failed" | "superseded";
export type ActionType = "transition" | "prepare" | "research" | "draft" | "applying" | "cancelApplying" | "retry" | "dismiss" | "decision" | "answers" | "approval" | "receipt" | "recorded";
export type RoleScope = { sheetId: string; roleId: string };
export type RoleSnapshot = Record<string, string>;
export type ApprovedPaths = { contentPath?: string; ledgerPath?: string; stylePath?: string; legacyVoicePath?: string };
export type WorkflowError = Error & { code: string; status: number; workflowError: true };
export type WorkflowApproval = { version: string; grants: string[]; approvedAt: string };
export type WorkflowReceipt = {
  id: string; version: string; destination: string; confirmationId: string; confirmedAt: string;
  status: string; files: ReceiptFile[]; recordedAt?: string;
};
export type ReceiptFile = { fieldId: string; id: string; sha256: string; filename: string };
export type WorkflowAnswer = { fieldId: string; fieldSignature: string; version: string; value: string; evidenceRefs: string[] };
export type ActionInput = {
  undo?: boolean; applying?: boolean; sourceSnapshotRef?: string; description?: string; sourceUrl?: string; audience?: string;
  style?: string; template?: string; dossierVersion?: string; job?: JobKind; decision?: string; answers?: WorkflowAnswer[];
  grants?: string[]; version?: string; confirmationId?: string; confirmedAt?: string;
  destination?: string; files?: ReceiptFile[]; ownerConfirmed?: boolean; receiptId?: string;
  basePacketVersion?: string; runId?: string; revision?: { resume?: { claimIds: string[] }; letter?: { paragraphs: string[] } };
};
export type WorkflowAction = RoleScope & {
  actionId: string; type: ActionType; snapshot: RoleSnapshot; from: string; to: string; input: ActionInput;
};
export type Dossier = Awaited<ReturnType<typeof import("./role-dossier.mjs").buildRoleDossier>>;
export type Form = Awaited<ReturnType<typeof import("./workflow-applying.mjs").inspectWorkflowForm>>;
export type WorkflowArtifact = import("./workflow-office-audit.mjs").PacketFile & { sha256: string; bytes?: number; url?: string };
export type WorkflowPacket = Omit<import("./workflow-office.mjs").WorkflowPacket, "files"> & {
  files: WorkflowArtifact[]; _sources?: ApprovedPaths;
};
export type WorkflowAudit = {
  status: string; reason?: string; packetVersion?: string; dossierVersion?: string; evidenceRevision?: string;
  ownerWording?: number; issues?: unknown[];
  files?: { id: string; sha256: string }[];
  answers?: { fieldId: string; version: string; sha256: string; status?: string; evidenceRefs?: string[] }[];
};
export type WorkflowHandoff = import("./workflow-applying.mjs").Handoff;
export type ApplyingState = {
  attemptId: string; status: string; startedAt: string; finishedAt?: string;
  form: Form | null; audit: WorkflowAudit | null; handoff: WorkflowHandoff | null;
  approval: WorkflowApproval | null; answers: WorkflowAnswer[];
};
export type JobContext = {
  snapshot: RoleSnapshot; dossier: Dossier | null; packet: WorkflowPacket | null; answers: WorkflowAnswer[];
  input: ActionInput; pinned: ApprovedPaths | null;
};
export type WorkflowJob = {
  kind: JobKind; actionId: string; status: JobStatus; queuedAt?: string; startedAt?: string; finishedAt?: string;
  runs: number; attemptId?: string | null; context?: JobContext; error?: string;
};
export type StoredRole = RoleScope & {
  snapshot: RoleSnapshot; stage: string; dossier: Dossier | null; packet: WorkflowPacket | null;
  packetHistory: WorkflowPacket[]; applying: ApplyingState | null; decision: string | null;
  receipt: WorkflowReceipt | null; jobs: Record<JobKind, WorkflowJob | null>;
  /** Set by the unattended run; absent on roles saved before it existed. */
  prepare?: { runId: string; at: string } | null;
  /** Documents this role's move asked for; kept until they land or fail, so a restart or a failed posting read doesn't lose them. */
  autoDraft?: { actionId: string; at: string } | null;
  revision: number; createdAt: string; updatedAt: string;
};
export type OperationArgs = {
  role: RoleSnapshot & { id: string; sheetId: string }; previous: Dossier | null; dossier: Dossier | null;
  packet: WorkflowPacket | null; answers: WorkflowAnswer[]; input: ActionInput;
  signal: AbortSignal; pinned: ApprovedPaths | null;
  /** The action that queued this work; `ap.` ids come from the unattended run. */
  actionId?: string;
};
export type HandoffArgs = Pick<OperationArgs, "role" | "dossier" | "packet" | "answers"> & { form: Form | null; audit: WorkflowAudit | null };
export type ApprovalOps = {
  validateApproval?: (args: { handoff?: WorkflowHandoff | null; approval: ActionInput; now: () => Date }) => {
    ok: boolean; code?: string; detail?: string; approval?: WorkflowApproval;
  };
  validateReceipt?: (args: { handoff?: WorkflowHandoff | null; approval?: WorkflowApproval | null; receipt: ActionInput; now: () => Date }) => {
    ok: boolean; code?: string; detail?: string; receipt?: WorkflowReceipt;
  };
};
export type WorkflowOperations = ApprovalOps & {
  research: (args: OperationArgs) => Promise<Dossier>;
  draft: (args: OperationArgs & { workDir: string; version: string; packetId: string }) => Promise<WorkflowPacket>;
  form: (args: OperationArgs) => Promise<Form>;
  audit: (args: OperationArgs & { workDir: string | null }) => Promise<WorkflowAudit>;
  activeEvidenceVersion?: (scope: RoleScope) => Promise<string | null>;
  composeHandoff?: (args: HandoffArgs) => WorkflowHandoff;
  pinDraft?: (args: { action: WorkflowAction; role: StoredRole; directory: string }) => Promise<ApprovedPaths>;
};
export type WorkResult = { kind: "research"; value: Dossier } | { kind: "draft"; value: WorkflowPacket } |
  { kind: "form"; value: Form } | { kind: "audit"; value: WorkflowAudit };
