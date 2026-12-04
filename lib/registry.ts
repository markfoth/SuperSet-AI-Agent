import type { Supplier } from './fixtures';
import type { Disclosure, Evidence } from './types';
import snapshot from './colorado-snapshot.json' with { type: 'json' };
import hummerSnapshot from './hummer-registry-snapshot.json' with { type: 'json' };
import tradeSnapshot from './trade-name-snapshot.json' with { type: 'json' };

const dataset = 'https://data.colorado.gov/Business/Business-Entities-in-Colorado/4ykn-tg5h';
const endpoint = 'https://data.colorado.gov/resource/4ykn-tg5h.json';
const fields = 'entityid,entityname,entitystatus';
const tradeDataset = 'https://data.colorado.gov/Business/Trade-Names-for-Businesses-in-Colorado/u7sb-g482';
const tradeEndpoint = 'https://data.colorado.gov/resource/u7sb-g482.json';
const tradeFields = 'entityid,mastertradenameid,tradenamedescription,registrantorganization,effectivedate';
const maxSnapshotAgeMs = 24 * 60 * 60 * 1000;
const normalizedName = (name: string) => name.trim().toLowerCase().replace(/\s+/g, ' ');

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
type Progress = (state: 'pending' | 'complete' | 'warning' | 'unavailable', text: string, evidence?: Evidence[]) => void;

interface LookupOptions<T> {
  fetcher?: typeof fetch;
  now?: () => Date;
  saved?: T;
  progress?: Progress;
}

function isFresh(retrievedAt: string, now: Date) {
  const age = +now - Date.parse(retrievedAt);
  return age >= 0 && age <= maxSnapshotAgeMs;
}

function queryUrl(endpoint: string, entityId: string, selectedFields: string) {
  const url = new URL(endpoint);
  url.searchParams.set('entityid', entityId);
  url.searchParams.set('$select', selectedFields);
  return url;
}

export function syntheticRegistration(supplier: Supplier, at: string): Registration {
  return {
    state: 'pass', status: 'Good Standing', reason: 'The synthetic registration matches the expected entity ID.',
    evidence: { id: 'REG-SYN', source: 'PAYGATE synthetic company register', mode: 'Synthetic', retrievedAt: at,
      sourceDate: '2026-12-03', details: [['Entity ID', supplier.entityId], ['Registered name', supplier.legalName], ['Registry status', 'Good Standing']] },
  };
}

function classify(record: RegistryRecord, expectedName: string, mode: 'Live' | 'Saved snapshot', at: string): Registration {
  const status = record.entitystatus;
  const accepted = status === 'Good Standing';
  const adverse = ['Delinquent', 'Dissolved', 'Withdrawn', 'Revoked', 'Expired', 'Administratively Dissolved', 'Administratively Dissolved (Historical)'].includes(status);
  const state = adverse ? 'adverse' : normalizedName(record.entityname) !== normalizedName(expectedName) ? 'ambiguous' : accepted ? 'pass' : 'unknown';
  return {
    state, status,
    reason: state === 'pass' ? 'The Colorado registry returned the expected entity ID in Good Standing.'
      : state === 'adverse' ? `The Colorado registry returned ${status}, which requires review.`
        : state === 'ambiguous' ? 'The legal name in the Colorado registry differs from the supplier record.'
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
  fetcher = fetch, now = () => new Date(), saved = supplier.entityId === hummerSnapshot.entityid ? hummerSnapshot : snapshot, progress,
}: LookupOptions<RegistrySnapshot> = {}): Promise<Registration> {
  const at = now().toISOString();
  if (supplier.registry === 'synthetic') {
    progress?.('pending', 'Reading the synthetic registration');
    emit({ kind: 'local', source: 'Treasury', label: 'Synthetic registration read', at });
    const result = syntheticRegistration(supplier, at);
    progress?.('complete', `${result.status} · Synthetic record`, [result.evidence]);
    return result;
  }

  const url = queryUrl(endpoint, supplier.entityId, fields);
  progress?.('pending', 'Querying Colorado’s business register');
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
    if (!Array.isArray(result) || result.length === 0 || result.some((row) => !isRecord(row) || row.entityid !== supplier.entityId)) {
      const detail = 'The Colorado registry returned no verifiable record for the expected entity ID.';
      const failure = unavailable(detail, 'ambiguous');
      progress?.('warning', detail, [failure.evidence]);
      return failure;
    }
    const records = result.map(({ entityid, entityname, entitystatus }: RegistryRecord) => ({ entityid, entityname, entitystatus }));
    if (new Set(records.map((record) => JSON.stringify(record))).size !== 1) {
      const detail = 'The Colorado registry returned conflicting relevant values for the expected entity ID.';
      const failure = unavailable(detail, 'ambiguous');
      progress?.('warning', detail, [failure.evidence]);
      return failure;
    }
    const record = records[0];
    const retrievedAt = now().toISOString();
    const live = classify(record, supplier.legalName, 'Live', retrievedAt);
    progress?.(live.state === 'pass' ? 'complete' : 'warning', live.state === 'pass' ? `${live.status} · Live response` : live.reason, [live.evidence]);
    return { ...live, liveRecord: { ...record, retrievedAt } };
  } catch {
    const age = +now() - Date.parse(saved.retrievedAt);
    if (isRecord(saved) && supplier.entityId === saved.entityid && isFresh(saved.retrievedAt, now())) {
      emit({ kind: 'local', source: 'Treasury', label: 'Registry unavailable · saved snapshot read', at: now().toISOString() });
      const fallback = classify(saved, supplier.legalName, 'Saved snapshot', saved.retrievedAt);
      fallback.evidence.details.push(['Connection', 'Live registry unavailable. Snapshot is within the 24-hour window.']);
      progress?.(fallback.state === 'pass' ? 'complete' : 'warning', `Saved snapshot used · Retrieved ${saved.retrievedAt}`, [fallback.evidence]);
      return fallback;
    }
    emit({ kind: 'local', source: 'Treasury', label: 'Registry unavailable · no fresh snapshot', at: now().toISOString() });
    const failure = unavailable('The Colorado registry is unavailable and no fresh snapshot could be used.');
    if (supplier.entityId === saved.entityid && Number.isFinite(age) && age >= 0) {
      failure.evidence.details.push(['Saved snapshot retrieved', saved.retrievedAt], ['Snapshot', 'Outside the 24-hour window.']);
    }
    progress?.('unavailable', 'Registry unavailable · Review required', [failure.evidence]);
    return failure;
  }
}

export interface TradeNameRecord {
  entityid: string;
  mastertradenameid: string;
  tradenamedescription: string;
  registrantorganization: string;
  effectivedate: string;
}

export interface TradeNameSnapshot {
  entityid: string;
  records: TradeNameRecord[];
  retrievedAt: string;
}

export interface TradeNameLookup {
  state: 'pass' | 'unavailable' | 'ambiguous' | 'unmatched';
  filing?: TradeNameRecord;
  evidence: Evidence;
  reason: string;
  liveRecord?: TradeNameSnapshot;
}

function publicTradeRecord(value: unknown): TradeNameRecord | undefined {
  if (!value || typeof value !== 'object') return;
  const { entityid, mastertradenameid, tradenamedescription, registrantorganization, effectivedate } = value as Partial<TradeNameRecord>;
  if (typeof entityid !== 'string' || !/^\d{11}$/.test(entityid)
    || typeof mastertradenameid !== 'string' || !/^\d{11}$/.test(mastertradenameid)
    || typeof tradenamedescription !== 'string' || !tradenamedescription.trim() || tradenamedescription.length > 200
    || typeof registrantorganization !== 'string' || !registrantorganization.trim() || registrantorganization.length > 200
    || typeof effectivedate !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:T[\d:.]+)?$/.test(effectivedate)
    || !Number.isFinite(Date.parse(effectivedate))) return;
  return { entityid, mastertradenameid, tradenamedescription, registrantorganization, effectivedate };
}

function assessTradeName(supplier: Supplier, records: TradeNameRecord[], mode: Evidence['mode'], at: string): TradeNameLookup {
  const candidates = records.filter((record) => normalizedName(record.tradenamedescription) === normalizedName(supplier.invoiceName));
  const filing = candidates.length === 1 ? candidates[0] : undefined;
  if (!filing || filing.entityid !== supplier.entityId || normalizedName(filing.registrantorganization) !== normalizedName(supplier.legalName)) {
    return tradeFailure(supplier.entityId, candidates.length ? 'ambiguous' : 'unmatched', mode, at,
      candidates.length ? 'Colorado trade-name filings do not establish one matching link to the supplier on file.' : 'The Colorado trade-name register did not return a filed name matching the invoice.');
  }
  const filingUrl = new URL(tradeEndpoint);
  filingUrl.searchParams.set('mastertradenameid', filing.mastertradenameid);
  filingUrl.searchParams.set('$select', tradeFields);
  return {
    state: 'pass', filing, reason: 'The Colorado filing links the invoice name to the supplier on file.',
    evidence: { id: `TRADE-${filing.mastertradenameid}`, source: 'Colorado Department of State · Trade Names', mode,
      retrievedAt: at, sourceDate: filing.effectivedate.slice(0, 10), url: filingUrl.toString(),
      details: [['Filing ID', filing.mastertradenameid], ['Filed trade name', filing.tradenamedescription],
        ['Registrant organization', filing.registrantorganization], ['Entity ID', filing.entityid]] },
  };
}

function tradeFailure(entityId: string, state: TradeNameLookup['state'], mode: Evidence['mode'], at: string, reason: string): TradeNameLookup {
  return { state, reason, evidence: { id: 'TRADE-CO', source: 'Colorado Department of State · Trade Names', mode,
    retrievedAt: at, url: tradeDataset, details: [['Expected entity ID', entityId], ['Lookup result', reason]] } };
}

function parseTradeRecords(raw: unknown, entityId: string): TradeNameRecord[] | undefined {
  if (!Array.isArray(raw) || raw.length >= 1000) return;
  const records = new Map<string, TradeNameRecord>();
  for (const value of raw) {
    const record = publicTradeRecord(value);
    if (!record || record.entityid !== entityId) return;
    const key = JSON.stringify(record);
    const prior = records.get(record.mastertradenameid);
    if (prior && JSON.stringify(prior) !== key) return;
    records.set(record.mastertradenameid, record);
  }
  return [...records.values()];
}

export async function getTradeName(supplier: Supplier, emit: Emit, {
  fetcher = fetch, now = () => new Date(), saved = tradeSnapshot, progress,
}: LookupOptions<TradeNameSnapshot> = {}): Promise<TradeNameLookup> {
  const at = now().toISOString();
  const url = queryUrl(tradeEndpoint, supplier.entityId, tradeFields);
  progress?.('pending', 'Querying Colorado’s trade-name register');
  emit({ kind: 'outbound', source: 'Colorado trade-name register', label: 'Public trade-name lookup', at,
    fields: { entityid: supplier.entityId, $select: tradeFields }, request: { method: 'GET', url: url.toString() } });
  try {
    const response = await fetcher(url, { signal: AbortSignal.timeout(7000), redirect: 'error', cache: 'no-store' });
    if (!response.ok) throw new Error('Trade-name request failed');
    const records = parseTradeRecords(await response.json(), supplier.entityId);
    const retrievedAt = now().toISOString();
    if (!records) {
      const reason = 'The Colorado trade-name register returned unverified or conflicting records for this entity ID.';
      const lookup = tradeFailure(supplier.entityId, 'ambiguous', 'Live', retrievedAt, reason);
      progress?.('warning', reason, [lookup.evidence]);
      return lookup;
    }
    const lookup = assessTradeName(supplier, records, 'Live', retrievedAt);
    progress?.(lookup.state === 'pass' ? 'complete' : 'warning', lookup.filing ? `Filing ${lookup.filing.mastertradenameid} links both names · Live response` : lookup.reason, [lookup.evidence]);
    return { ...lookup, liveRecord: { entityid: supplier.entityId, records, retrievedAt } };
  } catch {
    const records = supplier.entityId === saved.entityid && isFresh(saved.retrievedAt, now())
      ? parseTradeRecords(saved.records, supplier.entityId) : undefined;
    if (records) {
      emit({ kind: 'local', source: 'Treasury', label: 'Trade-name register unavailable · saved snapshot read', at: now().toISOString() });
      const lookup = assessTradeName(supplier, records, 'Saved snapshot', saved.retrievedAt);
      lookup.evidence.details.push(['Connection', 'Live trade-name register unavailable. Snapshot is within the 24-hour window.']);
      progress?.(lookup.state === 'pass' ? 'complete' : 'warning', `Saved snapshot used · Retrieved ${saved.retrievedAt}`, [lookup.evidence]);
      return lookup;
    }
    const reason = 'The Colorado trade-name register is unavailable and no fresh snapshot could be used.';
    emit({ kind: 'local', source: 'Treasury', label: 'Trade-name register unavailable · no fresh snapshot', at: now().toISOString() });
    const lookup = tradeFailure(supplier.entityId, 'unavailable', 'Live', now().toISOString(), reason);
    if (supplier.entityId === saved.entityid && +now() - Date.parse(saved.retrievedAt) > maxSnapshotAgeMs) {
      lookup.evidence.details.push(['Saved snapshot retrieved', saved.retrievedAt], ['Snapshot', 'Outside the 24-hour window.']);
    }
    progress?.('unavailable', 'Trade-name register unavailable · Review required', [lookup.evidence]);
    return lookup;
  }
}
