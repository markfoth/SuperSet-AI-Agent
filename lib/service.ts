import { randomUUID } from 'node:crypto';
import recordedReview from './acme-replay.json' with { type: 'json' };
import { claudeConfig, comparePayload, investigate } from './claude.ts';
import { caseCard, demoAccount } from './fixtures.ts';
import { approvers } from './payments.ts';
import { discoverWebsite } from './website.ts';
import { isRealCase, realActionDetails, realCaseCards, verifyReal } from './real-cases.ts';
import { getRegistration, getTradeName, type TradeNameLookup } from './registry.ts';
import { casePayload, compareDestination, createReview, factualFinding } from './rules.ts';
import { DeskError, Store } from './store.ts';
import type { CheckProgress, Desk, Disclosure, Evidence, LocalAction, Run, VerifyEvent } from './types';

let localStore: Store | undefined;
export const store = () => localStore ??= new Store();

const replay = { ...recordedReview, id: 'acme-offline-replay', versionId: 'replay' } as Run;

export function desk(): Desk {
  const db = store();
  return { cases: [...db.suppliers().map(caseCard), ...realCaseCards()], versions: db.versions(), runs: db.runs(), replay, claudeConfigured: Boolean(claudeConfig()), approvers };
}

const researching = new Map<string, Promise<Run>>();
export async function researchWebsite(runId: string, db = store()) {
  const run = db.run(runId);
  if (!run) throw new DeskError('Verify this payment before researching the supplier.');
  if (run.website?.url) return run;
  const existing = researching.get(runId);
  if (existing) return existing;
  const task = (async () => {
    const { evidence, event } = await discoverWebsite(db.version(run.versionId).caseId);
    return db.saveWebsite(runId, evidence, event);
  })();
  researching.set(runId, task);
  try { return await task; } finally { researching.delete(runId); }
}

export async function verify(versionId: string, emit: (event: VerifyEvent) => void, db = store(), {
  registry = getRegistration, tradeRegistry = getTradeName, claude = investigate,
} = {}, runId: string = randomUUID()): Promise<Run> {
  const version = db.version(versionId);
  const priorDecision = db.manualReview(versionId);
  if (priorDecision && priorDecision.state !== 'pending') throw new DeskError('Create a new payment version before rechecking a decided payment.');
  if (isRealCase(version.caseId)) return verifyReal(version, emit, db, runId);
  const supplier = db.supplier(version.caseId);
  const account = demoAccount(supplier, version);
  const progress: CheckProgress[] = [];
  const started = new Map<string, number>();
  const report = (checkId: string, source: string) => (state: CheckProgress['state'], text: string, evidence?: Evidence[]) => {
    const clock = performance.now();
    if (state === 'pending') started.set(checkId, clock);
    const start = started.get(checkId);
    const at = new Date().toISOString();
    const trace: Evidence[] | undefined = !evidence && state !== 'pending' ? [{ id: `TRACE-${checkId}`, source, retrievedAt: at,
      mode: checkId === 'claude' && state !== 'unavailable' ? 'Live' : 'Synthetic', details: [['Finding', text]] }] : evidence;
    const event: CheckProgress = { runId, versionId, checkId, sequence: progress.length + 1, source, state, text, evidence: trace,
      at, ...(state !== 'pending' && start !== undefined ? { elapsedMs: Math.round(clock - start) } : {}) };
    if (state !== 'pending') started.delete(checkId);
    progress.push(event);
    emit({ type: 'progress', value: event });
  };
  const reportDestination = report('destination', 'Treasury record');
  reportDestination('pending', 'Comparing payment destination');
  const destination = compareDestination(supplier.trusted, account);
  emit({ type: 'destination', value: destination });
  const destinationText = {
    matches: 'Payment destination matches', changed: 'Payment destination differs', no_verified_account: 'No verified account on file',
  }[destination];
  reportDestination(destination === 'matches' ? 'complete' : 'warning', destinationText, [{
    id: 'BANK-REF', source: 'Treasury verified destination record', mode: 'Synthetic',
    retrievedAt: new Date().toISOString(), sourceDate: supplier.trusted?.verifiedAt, details: [['Finding', destinationText]],
  }]);
  const events: Disclosure[] = [];
  const dispatch = (entry: Disclosure) => {
    events.push(entry);
    emit({ type: 'disclosure', value: entry });
  };
  const saved = supplier.registry === 'colorado' ? db.registrySnapshot(supplier.entityId) : undefined;
  const registration = await registry(supplier, dispatch, { saved, progress: report('registration', supplier.registry === 'colorado' ? 'Colorado business register' : 'Synthetic register') });
  if (registration.liveRecord) db.saveRegistrySnapshot(registration.liveRecord);

  const financial = supplier.financial;
  if (supplier.requiresFinancial || financial?.code === 'adverse') {
    const reportFinancial = report('financial', 'Treasury risk register');
    reportFinancial('pending', 'Checking required financial evidence');
    const fresh = financial && Date.parse(financial.expiresAt) >= Date.now();
    reportFinancial(!fresh || financial?.code === 'adverse' ? 'warning' : 'complete',
      financial?.code === 'adverse' ? 'Adverse financial signal recorded' : fresh ? 'Required financial evidence checked' : 'Current financial evidence required');
  }

  let tradeName: TradeNameLookup | undefined;
  let tradePromise: Promise<TradeNameLookup> | undefined;
  const resolveTradeName = supplier.requireTradeNameFiling ? () => tradePromise ??= (async () => {
    const check = await tradeRegistry(supplier, dispatch, { saved: db.tradeNameSnapshot(supplier.entityId),
      progress: report('trade_name', 'Colorado trade-name register') });
    tradeName = check;
    if (check.liveRecord) db.saveTradeNameSnapshot(check.liveRecord);
    const reportOnboarding = report('onboarding', 'Treasury supplier record');
    reportOnboarding('pending', 'Checking supplier onboarding evidence');
    const valid = factualFinding(supplier, check) === 'approved_alias';
    dispatch({ kind: 'local', source: 'Treasury', label: 'Synthetic supplier onboarding checked', at: new Date().toISOString() });
    reportOnboarding(valid ? 'complete' : 'warning', valid ? 'Supplier onboarding confirms the filed name' : 'Filed name and onboarding could not be confirmed together');
    return check;
  })() : undefined;
  const result = supplier.custom ? { finding: factualFinding(supplier), investigation: 'Local rules · Custom payment kept private' } :
    await claude(supplier, casePayload(supplier, destination), registration, dispatch, undefined, undefined,
      { resolveTradeName, progress: report('claude', 'Claude') });

  // Only compare stable business data across the same evidence revision.
  const evidenceRevision: unknown[] = [supplier.nameEvidence, supplier.financial, registration.state, registration.status, registration.evidence.mode,
    registration.evidence.mode === 'Saved snapshot' ? registration.evidence.retrievedAt : registration.evidence.sourceDate,
    registration.evidence.details];
  if (supplier.requireTradeNameFiling) evidenceRevision.push(tradeName?.state, tradeName?.evidence.mode,
    tradeName?.evidence.mode === 'Saved snapshot' ? tradeName.evidence.retrievedAt : tradeName?.evidence.sourceDate, tradeName?.filing);
  const revision = JSON.stringify(evidenceRevision);
  const firstClaude = events.find((entry) => entry.casePayload);
  if (firstClaude?.casePayload) {
    const previous = firstClaude.delivery !== 'attempted' && (!supplier.requireTradeNameFiling || tradeName?.state === 'pass')
      ? db.previousPayload(supplier.id, revision) : undefined;
    firstClaude.comparisonState = previous ? 'available' : 'unavailable';
    if (previous) firstClaude.comparison = { ...comparePayload(firstClaude.casePayload, previous.payload), previousVersionId: previous.versionId };
  }
  const review = createReview(supplier, account, registration, result.finding, result.investigation, new Date().toISOString(), tradeName);
  const evidenceByCheck: Record<string, number> = { onboarding: 0, claude: 0, financial: 3 };
  for (const entry of progress) {
    if (entry.state !== 'pending' && Object.hasOwn(evidenceByCheck, entry.checkId)) {
      entry.evidence = [...(entry.evidence ?? []), ...review.rows[evidenceByCheck[entry.checkId]].evidence];
    }
  }
  return db.saveRun({ id: runId, versionId, ...review, events, progress }, revision);
}

export function act(runId: string, db = store()): LocalAction {
  return db.act(runId, (run, version) => {
    if (isRealCase(version.caseId)) return { id: randomUUID(), createdAt: new Date().toISOString(), kind: run.action, details: realActionDetails(run) };
    const supplier = db.supplier(version.caseId);
    const details = {
      exception: run.explanation.map((item) => item.text),
      callback: [`Call ${supplier.contact?.name} at ${supplier.contact?.phone} using the supplier record.`, 'Payment remains held.'],
      owner: [`Ask ${supplier.owner} to provide an independently verified supplier contact.`, 'Payment remains held.'],
      queue: ['Returned to the simulated approval queue. The authorised approver retains the payment decision.'],
    }[run.action];
    return { id: randomUUID(), createdAt: new Date().toISOString(), kind: run.action, details };
  });
}
