import type { Supplier } from './fixtures';
import type { Disclosure, Evidence } from './types';
import snapshot from './colorado-snapshot.json' with { type: 'json' };

const dataset = 'https://data.colorado.gov/Business/Business-Entities-in-Colorado/4ykn-tg5h';
const endpoint = 'https://data.colorado.gov/resource/4ykn-tg5h.json';
const fields = 'entityid,entityname,entitystatus';
const maxSnapshotAgeMs = 24 * 60 * 60 * 1000;

interface RegistryRecord { entityid: string; entityname: string; entitystatus: string; }
export interface RegistrySnapshot extends RegistryRecord { retrievedAt: string; }
export interface Registration {
  state: 'pass' | 'unavailable' | 'adverse' | 'unknown' | 'ambiguous';
  status?: string;
  evidence: Evidence;
  reason: string;
  liveRecord?: RegistrySnapshot;
}

type Emit = (event: Disclosure) => void;

export function syntheticRegistration(supplier: Supplier, at: string): Registration {
  return {
    state: 'pass', status: 'Good Standing', reason: 'The synthetic registration matches the expected entity ID.',
    evidence: { id: 'REG-SYN', source: 'PAYGATE synthetic company register', mode: 'Synthetic', retrievedAt: at,
      sourceDate: '2026-12-03', details: [['Entity ID', supplier.entityId], ['Registered name', supplier.legalName], ['Registry status', 'Good Standing']] },
  };
}

function classify(record: RegistryRecord, mode: 'Live' | 'Saved snapshot', at: string): Registration {
  const status = record.entitystatus;
  const accepted = status === 'Good Standing';
  const adverse = ['Delinquent', 'Dissolved', 'Withdrawn', 'Revoked', 'Expired', 'Administratively Dissolved', 'Administratively Dissolved (Historical)'].includes(status);
  const state = accepted ? 'pass' : adverse ? 'adverse' : 'unknown';
  return {
    state, status,
    reason: accepted ? 'The Colorado registry returned the expected entity ID in Good Standing.'
      : adverse ? `The Colorado registry returned ${status}, which requires review.`
        : 'The Colorado registry returned a status the demo cannot verify as acceptable.',
    evidence: { id: 'REG-CO', source: 'Colorado · Business Entities in Colorado', mode, retrievedAt: at, url: dataset,
      details: [['Entity ID', record.entityid], ['Registered name', record.entityname], ['Registry status', status]] },
  };
}

function isRecord(value: unknown): value is RegistryRecord {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return Object.values({ id: record.entityid, name: record.entityname, status: record.entitystatus })
    .every((field) => typeof field === 'string' && field.trim() && field.length <= 200);
}

export async function getRegistration(supplier: Supplier, emit: Emit, {
  fetcher = fetch, now = () => new Date(), saved = snapshot as RegistrySnapshot,
} = {}): Promise<Registration> {
  const at = now().toISOString();
  if (supplier.registry === 'synthetic') {
    emit({ kind: 'local', source: 'Treasury', label: 'Synthetic registration read', at });
    return syntheticRegistration(supplier, at);
  }

  const url = new URL(endpoint);
  url.searchParams.set('entityid', supplier.entityId);
  url.searchParams.set('$select', fields);
  emit({ kind: 'outbound', source: 'Colorado state register', label: 'Public entity lookup', at,
    fields: { entityid: supplier.entityId, $select: fields }, request: { method: 'GET', url: url.toString() } });
  const unavailable = (detail: string, state: Registration['state'] = 'unavailable'): Registration => ({
    state, reason: detail,
    evidence: { id: 'REG-CO', source: 'Colorado · Business Entities in Colorado', mode: 'Live', retrievedAt: at, url: dataset,
      details: [['Expected entity ID', supplier.entityId], ['Lookup result', detail]] },
  });

  try {
    const response = await fetcher(url, { signal: AbortSignal.timeout(3500), redirect: 'error', cache: 'no-store' });
    if (!response.ok) throw new Error('Registry request failed');
    const result: unknown = await response.json();
    if (!Array.isArray(result) || result.length !== 1 || !isRecord(result[0]) || result[0].entityid !== supplier.entityId) {
      return unavailable('The Colorado registry did not return one valid record with the expected entity ID.', 'ambiguous');
    }
    const record = result[0];
    const retrievedAt = now().toISOString();
    return { ...classify(record, 'Live', retrievedAt),
      liveRecord: { entityid: record.entityid, entityname: record.entityname, entitystatus: record.entitystatus, retrievedAt } };
  } catch {
    const age = +now() - Date.parse(saved.retrievedAt);
    if (isRecord(saved) && supplier.entityId === saved.entityid && age >= 0 && age <= maxSnapshotAgeMs) {
      emit({ kind: 'local', source: 'Treasury', label: 'Registry unavailable · saved snapshot read', at: now().toISOString() });
      const fallback = classify(saved, 'Saved snapshot', saved.retrievedAt);
      fallback.evidence.details.push(['Connection', 'Live registry unavailable. Snapshot is within the 24-hour window.']);
      return fallback;
    }
    emit({ kind: 'local', source: 'Treasury', label: 'Registry unavailable · no fresh snapshot', at: now().toISOString() });
    const failure = unavailable('The Colorado registry is unavailable and no fresh snapshot could be used.');
    if (supplier.entityId === saved.entityid && Number.isFinite(age) && age >= 0) {
      failure.evidence.details.push(['Saved snapshot retrieved', saved.retrievedAt], ['Snapshot', 'Outside the 24-hour window.']);
    }
    return failure;
  }
}
