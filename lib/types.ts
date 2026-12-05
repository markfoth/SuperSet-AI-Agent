export type Destination = 'submitted' | 'on_file' | 'same_ending';
export type DestinationCheck = 'matches' | 'changed' | 'no_verified_account';
export type Decision = 'review' | 'hold' | 'ready';
export type ActionKind = 'exception' | 'callback' | 'owner' | 'queue';
export type EvidenceMode = 'Live' | 'Saved snapshot' | 'Synthetic';

export interface PaymentDocument { kind: 'Purchase order' | 'Receipt'; reference: string; purpose: string; }
export interface Approver { id: string; name: string; role: string; }
export interface ManualReview {
  versionId: string;
  approverId: string;
  state: 'pending' | 'approved' | 'declined';
  reason?: string;
  decidedAt?: string;
}

export interface Evidence {
  id: string;
  source: string;
  sourceDate?: string;
  retrievedAt: string;
  mode: EvidenceMode;
  url?: string;
  details: [string, string][];
}

export interface EvidenceRow {
  label: string;
  value: string;
  detail: string;
  tone: 'pass' | 'warn' | 'neutral';
  evidence: Evidence[];
}

export interface Clause { text: string; evidenceIds: string[]; }
export interface CasePayload {
  expected_legal_name: string;
  jurisdiction: string;
  name_check: 'exact_name' | 'needs_alias_evidence';
  destination_check: DestinationCheck;
}

export interface Disclosure {
  kind: 'outbound' | 'local';
  source: 'Claude' | 'Colorado state register' | 'Colorado trade-name register' | 'Treasury' | (string & {});   // real-company cases: 'GLEIF registry', 'VIES, the EU VAT check', 'Model (…)'
  label: string;
  at: string;
  request?: { method: string; url: string; body?: unknown };
  delivery?: 'attempted' | 'confirmed';
  fields?: Record<string, unknown>;
  casePayload?: CasePayload;
  comparisonState?: 'available' | 'unavailable';
  comparison?: { changed: (keyof CasePayload)[]; previous: CasePayload; previousVersionId?: string };
}

export interface CheckProgress {
  runId: string;
  versionId: string;
  checkId: string;
  sequence: number;
  source: string;
  state: 'pending' | 'complete' | 'warning' | 'unavailable';
  text: string;
  at: string;
  elapsedMs?: number;
  evidence?: Evidence[];
}

export interface Review {
  decision: Decision;
  action: ActionKind;
  explanation: Clause[];
  rows: EvidenceRow[];
  investigation: string;
  checkedAt: string;
}

export interface LocalAction {
  id: string;
  kind: ActionKind;
  createdAt: string;
  details: string[];
}

export interface Run extends Review {
  id: string;
  versionId: string;
  events: Disclosure[];
  progress?: CheckProgress[];
  actionRecord?: LocalAction;
  manualReview?: ManualReview;
  website?: Evidence;
  /** Real-company cases only: what lib/engine.ts found, for the page to draw. */
  paygate?: {
    verdict: 'approve' | 'escalate' | 'block';
    visual: unknown;
    handed: { field: string; label: string; private: boolean; sent: boolean; value: string }[];
    exposed: string[];
    truth: unknown;
    ms: number;
  };
}

export interface Version {
  id: string;
  number: number;
  caseId: string;
  amountCents: number;
  destination: Destination;
  createdAt: string;
}

export interface CaseCard {
  id: string;
  legalName: string;
  invoiceName: string;
  jurisdiction: string;
  entityId: string;
  category: string;
  reference: string;
  label: string;
  description: string;
  custom?: boolean;
  verifiedDestination?: boolean;
  currency?: string;   // ISO code; absent means USD
}

export interface Desk {
  cases: CaseCard[];
  versions: Version[];
  runs: Run[];
  replay: Run;
  claudeConfigured: boolean;
  approvers: Approver[];
}

export type VerifyEvent =
  | { type: 'destination'; value: DestinationCheck }
  | { type: 'progress'; value: CheckProgress }
  | { type: 'disclosure'; value: Disclosure }
  | { type: 'result'; value: Run }
  | { type: 'error'; value: string };
