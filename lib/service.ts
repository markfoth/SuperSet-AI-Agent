import { randomUUID } from 'node:crypto';
import recordedReview from './acme-replay.json' with { type: 'json' };
import { claudeConfig, comparePayload, investigate } from './claude.ts';
import { caseCard, demoAccount, supplierFor, suppliers } from './fixtures.ts';
import { getRegistration } from './registry.ts';
import { casePayload, compareDestination, createReview } from './rules.ts';
import { Store } from './store.ts';
import type { Desk, Disclosure, LocalAction, Run, VerifyEvent } from './types';

let localStore: Store | undefined;
export const store = () => localStore ??= new Store();

const replay = { ...recordedReview, id: 'acme-offline-replay', versionId: 'replay' } as Run;

export function desk(): Desk {
  return { cases: suppliers.map(caseCard), versions: store().versions(), runs: store().runs(), replay, claudeConfigured: Boolean(claudeConfig()) };
}

export async function verify(versionId: string, emit: (event: VerifyEvent) => void, db = store(), {
  registry = getRegistration, claude = investigate,
} = {}): Promise<Run> {
  const version = db.version(versionId);
  const supplier = supplierFor(version.caseId);
  const account = demoAccount(supplier, version);
  const destination = compareDestination(supplier.trusted, account);
  emit({ type: 'destination', value: destination });
  const events: Disclosure[] = [];
  const dispatch = (entry: Disclosure) => {
    events.push(entry);
    emit({ type: 'disclosure', value: entry });
  };
  const saved = supplier.registry === 'colorado' ? db.registrySnapshot(supplier.entityId) : undefined;
  const registration = await registry(supplier, dispatch, { saved });
  if (registration.liveRecord) db.saveRegistrySnapshot(registration.liveRecord);
  // Only compare stable business data across the same evidence revision.
  const revision = JSON.stringify([supplier.nameEvidence, supplier.financial, registration.state, registration.status, registration.evidence.mode,
    registration.evidence.mode === 'Saved snapshot' ? registration.evidence.retrievedAt : registration.evidence.sourceDate,
    registration.evidence.details]);
  const previous = db.previousPayload(supplier.id, revision);
  const result = await claude(supplier, casePayload(supplier, destination), registration, (entry) => {
    const comparison = entry.casePayload && previous ? comparePayload(entry.casePayload, previous) : undefined;
    dispatch(comparison ? { ...entry, comparison } : entry);
  });
  const review = createReview(supplier, account, registration, result.finding, result.investigation, new Date().toISOString());
  return db.saveRun({ id: randomUUID(), versionId, ...review, events }, revision);
}

export function act(runId: string, db = store()): LocalAction {
  return db.act(runId, (run, version) => {
    const supplier = supplierFor(version.caseId);
    const details = {
      exception: run.explanation.map((item) => item.text),
      callback: [`Call ${supplier.contact?.name} at ${supplier.contact?.phone} using the supplier record.`, 'Payment remains held.'],
      owner: [`Ask ${supplier.owner} to provide an independently verified supplier contact.`, 'Payment remains held.'],
      queue: ['Returned to the simulated approval queue. The authorised approver retains the payment decision.'],
    }[run.action];
    return { id: randomUUID(), createdAt: new Date().toISOString(), kind: run.action, details };
  });
}
