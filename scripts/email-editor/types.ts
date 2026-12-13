export const requestStatuses = [
  'received',
  'clarifying',
  'queued',
  'editing',
  'checking',
  'awaiting_approval',
  'publishing',
  'published',
  'blocked',
] as const;
export type RequestStatus = (typeof requestStatuses)[number];

/** Trusted, normalized transport output. This is not a MIME/authentication parser. */
export interface IncomingMessage {
  account: string;
  mailbox: string;
  uidValidity: number;
  uid: number;
  messageId: string;
  inReplyTo: string | null;
  references: string[];
  from: string[];
  subject: string;
  text: string;
  /** null means the adapter could not reliably isolate new plain text. */
  newText: string | null;
  authenticated: boolean;
  automatic: boolean;
  /** SHA-256 of the original RFC822 message retained in private storage. */
  sourceHash?: string;
  /** Verified signed-body binding; null explicitly detaches unsigned routing headers. */
  threadRequestId?: string | null;
}

export interface Review {
  version: number;
  baseSha: string;
  headSha: string;
  pullRequest: number;
  deploymentId: string;
  previewUrl: string;
  codeHash: string;
  approvedBy: string | null;
  consumed: boolean;
}

export interface Transition {
  at: string;
  from: RequestStatus;
  to: RequestStatus;
  reason: string;
}

export interface EditRequest {
  id: string;
  participant: string;
  subject: string;
  status: RequestStatus;
  version: number;
  messages: IncomingMessage[];
  history: Transition[];
  review: Review | null;
  reviewHistory: Review[];
  publication: { mergeSha: string; productionSha: string; url: string } | null;
}

export interface Receipt {
  deliveryKey: string;
  messageId: string;
  fingerprint: string;
  requestId: string | null;
}

export const deliveryStatuses = ['pending', 'in_flight', 'sent', 'uncertain', 'cancelled'] as const;
export interface OutgoingMessage {
  id: string;
  requestId: string;
  messageId: string;
  to: string;
  audience: 'participant' | 'admin';
  subject: string;
  inReplyTo: string;
  references: string[];
  text: string;
  status: (typeof deliveryStatuses)[number];
}

export interface EditorState {
  schemaVersion: 1;
  revision: number;
  requests: EditRequest[];
  receipts: Receipt[];
  outbox: OutgoingMessage[];
  mailbox: MailboxCursor | null;
  preparations: EditorialPreparation[];
  deliveries: EditorialDelivery[];
  publications: EditorialPublication[];
  workerJobs: WorkerJob[];
}

export interface WorkerJob {
  generation?: number;
  requestId: string;
  sourceMessageId: string;
  operation: 'prepare' | 'deliver' | 'publish' | 'manual';
  checkpoint: string;
  startedAt: number;
  failures: number;
  nextAttemptAt: number;
  halted: boolean;
}

export interface EditorialPublication {
  worktreeCleanup?: 'pending' | 'removing' | 'removed' | 'retained';
  requestId: string;
  preparationId: string;
  review: Review;
  treeSha: string;
  phase: 'merging' | 'waiting_production' | 'backport' | 'complete' | 'blocked';
  mergeSha: string | null;
  deploymentId: string | null;
  startedAt: string;
  problemNotified: boolean;
  backportUrl: string | null;
}

export interface EditorialDelivery {
  preparationId: string;
  phase:
    | 'validating'
    | 'committing'
    | 'pushing'
    | 'opening_pr'
    | 'waiting_preview'
    | 'offered'
    | 'failed'
    | 'superseded';
  treeSha: string | null;
  headSha: string | null;
  pullRequest: { number: number; url: string } | null;
  problemNotified: boolean;
}

export interface EditorialPreparation {
  engine?: 'code';
  codePlan?: import('./code-plan.ts').CodePlan | null;
  id: string;
  requestId: string;
  sourceMessageId: string;
  baseSha: string;
  snapshotDigest: string;
  branch: string;
  status: 'planning' | 'planned' | 'prepared' | 'clarified' | 'blocked' | 'failed' | 'superseded';
  decision: import('./editorial-decision.ts').EditorialDecision | null;
}

export interface MailboxCursor {
  account: string;
  mailbox: string;
  uidValidity: number;
  lastUid: number;
}

export interface EditorPolicy {
  allowedSenders: string[];
  ownAddress: string;
  adminAddress: string;
}

export interface WorkflowContext {
  now: () => string;
  id: () => string;
  code: () => string;
  messageIdDomain?: string;
}

/** An adapter must verify these remotely immediately before attempting a merge. */
export interface PublicationObservation {
  baseSha: string;
  headSha: string;
  pullRequest: number;
  deploymentId: string;
  previewUrl: string;
  checksPassed: boolean;
  previewAccessible: boolean;
  pullRequestOpen: boolean;
}

export const emptyState = (): EditorState => ({
  workerJobs: [],
  publications: [],
  schemaVersion: 1,
  revision: 0,
  requests: [],
  receipts: [],
  outbox: [],
  mailbox: null,
  preparations: [],
  deliveries: [],
});
