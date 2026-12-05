// The real-company cases: test invoices on real companies, checked by lib/engine.ts against live registries
// (GLEIF, the EU VAT check). This file turns one engine result into the desk's shapes: progress, disclosures, a run.
import * as engine from './engine.ts';
import type { Payment, Vendor } from './engine.ts';
import type { Store } from './store.ts';
import type { ActionKind, CaseCard, CasePayload, CheckProgress, Decision, DestinationCheck, Disclosure, Evidence, EvidenceRow, PaymentDocument, Run, VerifyEvent, Version } from './types';

// The parts of an engine result this file reads (the Python engine's keys, plus `brand`: what the vendor's own site says).
interface Call { at: string; to: string; what: string; payload: string; status: string }
interface RegistryRecord { id: string; legal_name: string; registration?: string | null; city?: string | null; country?: string | null;
  status: string; created?: string | null; ended?: string | null; ended_reason?: string | null; successor?: string | null }
interface Company { name: string; url: string; passage: string }
interface Brand { domain: string; operators: Company[]; invoice: 'named' | 'other' | null; via: 'model' | 'code'; pages: string[]; unreachable: string[] }
interface EngineResult {
  verdict: 'approve' | 'escalate' | 'block'; action: string; visual: { kind: string } | null;
  checks: { key: string; label: string; level: 'ok' | 'warn' | 'bad'; text: string }[];
  record: RegistryRecord | null; vies: { valid: boolean | null; name?: string | null; address?: string | null } | null;
  model: { used: boolean; reason: string; picked: string | null; accepted: boolean; status: string };
  brand: Brand | null;
  agent_saw: { field: string; label: string; private: boolean; sent: boolean; value: string }[];
  outbound: Call[]; exposed: string[]; truth: unknown; ms: number;
}

const groups: Record<string, string> = { saas: 'Software vendor', industrial: 'Industrial supplier', traps: 'Registry trap', delaware: 'Delaware company' };
const byId = new Map(engine.payments.map((payment) => [payment.id, payment]));
const mask = (bank: string) => `•••• ${bank.slice(-7)}`;
const cap = (text: string) => text.slice(0, 1).toUpperCase() + text.slice(1);

export const isRealCase = (id: string) => byId.has(id);

export const realCases: (CaseCard & { initialAmount: number })[] = engine.payments.map((payment) => ({
  id: payment.id, legalName: engine.findVendor(payment)?.legal_name ?? 'No supplier on file', invoiceName: payment.payee_name,
  jurisdiction: payment.jurisdiction || payment.country, entityId: payment.lei || payment.registration || payment.vat || 'none',
  category: groups[payment.slice] ?? payment.slice, reference: payment.invoice_no, label: 'Real company · test invoice',
  description: `${groups[payment.slice] ?? payment.slice} · ${payment.invoice_no} · real company, test invoice`,
  currency: payment.currency, initialAmount: Math.round(payment.amount * 100), verifiedDestination: Boolean(engine.findVendor(payment)),
}));

export function realCaseCards(): CaseCard[] {
  return realCases.map(({ initialAmount: _amount, ...card }) => card);
}

/** The invoice as this version has it: the presenter can change the amount and the destination, never the identity. */
function paymentFor(version: Pick<Version, 'caseId' | 'amountCents' | 'destination'>): Payment {
  const base = byId.get(version.caseId);
  if (!base) throw new Error('Unknown case.');
  const vendor = engine.findVendor(base);
  let bank = base.bank;
  if (version.destination === 'on_file' && vendor) bank = vendor.bank;
  if (version.destination === 'same_ending' && vendor) bank = `${base.country || 'XX'}00 DEMO 0000 7777 ${vendor.bank.slice(-7)}`;
  return { ...base, amount: version.amountCents / 100, bank };
}

export function realDocument(version: Version): PaymentDocument {
  const payment = paymentFor(version);
  return { kind: 'Receipt', reference: payment.invoice_no, purpose: payment.lines.map((line) => line.description).join('\n') || 'Simulated supplier invoice.' };
}

function bankEvidence(payment: Payment, known: Vendor | undefined, at: string): Evidence {
  const details: [string, string][] = [['Account on this payment', mask(payment.bank)]];
  if (known) details.push(['Account on file', mask(known.bank)], ['Compared', 'Whole account number, not the last digits'],
    ['Result', payment.bank === known.bank ? 'Same' : 'Different']);
  if (payment.note) details.push(['Note on the invoice', payment.note]);
  return { id: 'BANK-REF', source: 'Payment destination (test data, stayed in treasury)', mode: 'Synthetic', retrievedAt: at, details };
}

function sourceMode(calls: Call[], who: string): Evidence['mode'] | undefined {
  const mine = calls.filter((call) => call.to.startsWith(who));
  if (!mine.length) return undefined;
  return mine.some((call) => call.status.includes('saved answer')) ? 'Saved snapshot' : 'Live';
}

function review(result: EngineResult, payment: Payment, at: string) {
  const { outbound: calls, record, vies, model, brand } = result;
  const checks = Object.fromEntries(result.checks.map((check) => [check.key, check]));
  const vendor = engine.findVendor(payment);
  const look = vendor ? undefined : engine.lookalikeVendor(payment)[0];
  const known = vendor ?? look;
  const evidence: Record<string, Evidence> = {};

  const gleif = sourceMode(calls, 'GLEIF');
  if (gleif) {
    const details: [string, string][] = record ? [['LEI', record.id], ['Registered name', record.legal_name],
      ['Registration number', record.registration ?? 'not given'], ['Registered in', [record.city, record.country].filter(Boolean).join(', ')],
      ['Registry status', record.status], ['Registered since', record.created ?? 'not given']]
      : [['Lookup result', 'No matching record in the global LEI index']];
    if (record?.ended) details.push(['Ended', `${record.ended} ${(record.ended_reason ?? '').toLowerCase().replaceAll('_', ' ')}`.trim()]);
    if (record?.successor) details.push(['Successor', record.successor]);
    evidence['REG-GLEIF'] = { id: 'REG-GLEIF', source: 'GLEIF · Global Legal Entity Identifier index', mode: gleif, retrievedAt: at, details,
      url: record ? `https://search.gleif.org/#/record/${record.id}` : 'https://search.gleif.org/' };
  }
  const vat = sourceMode(calls, 'VIES');
  if (vat) {
    const details: [string, string][] = [['VAT number', payment.vat],
      ['Answer', !vies || vies.valid === null ? 'No answer from the service' : vies.valid ? 'Valid' : 'Not valid']];
    if (vies?.name) details.push(['Held by', vies.name], ['Address', vies.address ?? 'not given']);
    evidence['VAT-VIES'] = { id: 'VAT-VIES', source: 'VIES · EU VAT number check', mode: vat, retrievedAt: at, details,
      url: 'https://ec.europa.eu/taxation_customs/vies/' };
  }
  evidence.MODEL = { id: 'MODEL', source: `Model (${engine.MODEL}) · record match`, retrievedAt: at,
    mode: model.status === 'sent' ? 'Live' : 'Saved snapshot',
    details: [['Its job', 'Pick the registry record that matches the supplier. It never decides a payment.'],
      ['Call', model.status], ['Picked', model.picked ?? 'no record'], ['Reason given', model.reason || 'none'],
      ['Accepted by code', model.accepted ? 'Yes' : 'No: the record is not tied to the invoice']] };
  if (brand) {
    evidence.BRAND = { id: 'BRAND', source: `${brand.domain} · the supplier’s own legal pages`, retrievedAt: at,
      mode: sourceMode(calls, brand.domain) ?? 'Saved snapshot', url: brand.operators[0]?.url ?? brand.pages[0],
      details: [['Site', `${brand.domain}, from your vendor file, not from the invoice`],
        ...brand.operators.map((company): [string, string] => ['Company it names', `${company.name}: “…${company.passage}…”`]),
        ['Name on the invoice', payment.payee_name],
        ['Result', { named: 'The site names this company', other: 'The site does not name this company', none: 'The site named no company' }[brand.invoice ?? 'none']],
        ['Read by', brand.via === 'model' ? `Model (${engine.MODEL}) chose among the companies code found on the pages` : 'Code only: companies carrying the site’s name'],
        ...(brand.unreachable.length ? [['Could not read', brand.unreachable.join(', ')] as [string, string]] : [])] };
  }
  const vendorDetails: [string, string][] = known ? [['Supplier on file', known.legal_name], ['Registration number', known.registration ?? 'none'],
    ['LEI', known.lei ?? 'none'], ['VAT number', known.vat ?? 'none'], ['Paid since', known.bank_since], ['Payments made', String(known.payments_made)]]
    : [['Supplier on file', 'None: first payment']];
  if (known && !vendor) vendorDetails.unshift(['Match', 'Name only. The identifiers on the invoice are not this supplier’s.']);
  evidence['VENDOR-FILE'] = { id: 'VENDOR-FILE', source: 'Treasury vendor file (test data)', mode: 'Synthetic', retrievedAt: at,
    sourceDate: known?.bank_since, details: vendorDetails };
  evidence['BANK-REF'] = bankEvidence(payment, known, at);
  evidence.SCAN = { id: 'SCAN', source: 'Outbound scanner', mode: 'Live', retrievedAt: at, details: [
    ['Outbound calls scanned', String(calls.length)],
    ['Searched for', 'This invoice’s amount, bank details, buyer, invoice number, lines and note'],
    ['Private fields found', result.exposed.map((field) => engine.LABELS[field] ?? field).join(', ') || 'None'],
    ['Handed to the agent', result.agent_saw.filter((field) => field.sent).map((field) => field.label).join(', ')],
    ['Kept in treasury', result.agent_saw.filter((field) => !field.sent).map((field) => field.label).join(', ') || 'Nothing']] };

  const registers = ['REG-GLEIF', 'VAT-VIES'].filter((id) => evidence[id]);
  const cite: Record<string, string[]> = { real: [...registers, 'MODEL'], healthy: registers.length ? registers.slice(0, 1) : ['MODEL'], who: ['VENDOR-FILE', 'BANK-REF', ...(brand ? ['BRAND'] : [])] };
  const tone = (level: string): EvidenceRow['tone'] => level === 'ok' ? 'pass' : 'warn';
  const bankChanged = result.visual?.kind === 'bank';
  const values: Record<string, string> = {
    real: { ok: 'Matches official records', warn: 'Not confirmed', bad: 'Does not match' }[checks.real.level] ?? '',
    healthy: { ok: 'Active', warn: 'Needs a look', bad: 'Not active' }[checks.healthy.level] ?? '',
    who: bankChanged ? 'Changed' : vendor ? 'Matches account on file' : look ? 'Not your supplier' : 'No verified account on file',
  };
  const rows: EvidenceRow[] = ([['real', 'Supplier identity'], ['healthy', 'Registration'], ['who', 'Payment destination']] as const).map(([key, label]) => ({
    label, value: values[key], detail: checks[key].text, tone: tone(checks[key].level), evidence: cite[key].map((id) => evidence[id]) }));
  const exposed = result.exposed.length;
  rows.push({ label: 'Left treasury', tone: exposed ? 'warn' : 'pass', evidence: [evidence.SCAN],
    value: exposed ? `${exposed} private field${exposed === 1 ? '' : 's'} sent out` : 'No private field',
    detail: `${calls.length} outbound calls scanned for this invoice’s own amount, bank details, buyer and lines` });

  // The desk's three outcomes: ready = Approve; hold = only the bank details changed, so call back; review = anything else.
  const others = ['real', 'healthy', 'who'].filter((key) => checks[key].level !== 'ok' && !(key === 'who' && bankChanged));
  const decision: Decision = result.verdict === 'approve' ? 'ready' : bankChanged && !others.length && vendor ? 'hold' : 'review';
  const action: ActionKind = decision === 'ready' ? 'queue' : decision === 'hold' ? 'callback' : 'exception';
  const shown = ['real', 'healthy', 'who'].filter((key) => result.verdict === 'approve' || checks[key].level !== 'ok');
  if (decision === 'ready') shown.sort((a, b) => Number(b === 'who') - Number(a === 'who'));   // the desk leads with the destination clause
  const explanation = shown.map((key) => ({ text: checks[key].text, evidenceIds: cite[key] }));
  if (result.verdict !== 'approve') explanation.push({ text: result.action, evidenceIds: [known ? 'VENDOR-FILE' : 'BANK-REF'] });
  const investigation = `${model.used && model.accepted ? 'Model matched the record · code checked it' : model.used ? 'Model’s pick rejected by code · code matcher used' : 'Code matcher · no model answer'} · gate (code) said ${result.verdict}`;
  return { decision, action, explanation, rows, investigation, checkedAt: at, evidence };
}

export async function verifyReal(version: Version, emit: (event: VerifyEvent) => void, db: Store, runId: string,
  check: typeof engine.check = engine.check): Promise<Run> {
  const payment = paymentFor(version);
  const vendor = engine.findVendor(payment);
  const progress: CheckProgress[] = [];
  const started = new Map<string, number>();
  const report = (checkId: string, source: string) => (state: CheckProgress['state'], text: string, evidence?: Evidence[]) => {
    const clock = performance.now();
    if (state === 'pending') started.set(checkId, clock);
    const start = started.get(checkId);
    const event: CheckProgress = { runId, versionId: version.id, checkId, sequence: progress.length + 1, source, state, text, evidence,
      at: new Date().toISOString(), ...(state !== 'pending' && start !== undefined ? { elapsedMs: Math.round(clock - start) } : {}) };
    progress.push(event);
    emit({ type: 'progress', value: event });
  };
  const events: Disclosure[] = [];
  const dispatch = (entry: Disclosure) => { events.push(entry); emit({ type: 'disclosure', value: entry }); };

  const reportDestination = report('destination', 'Treasury vendor file');
  reportDestination('pending', 'Comparing payment destination');
  const destination: DestinationCheck = !vendor ? 'no_verified_account' : payment.bank === vendor.bank ? 'matches' : 'changed';
  emit({ type: 'destination', value: destination });
  reportDestination(destination === 'matches' ? 'complete' : 'warning',
    { matches: 'Payment destination matches', changed: 'Payment destination differs', no_verified_account: 'No verified account on file' }[destination],
    [bankEvidence(payment, vendor, new Date().toISOString())]);
  dispatch({ kind: 'local', source: 'Treasury', at: new Date().toISOString(),
    label: 'Invoice split · amount, bank details, buyer and invoice lines kept in treasury' });

  const reportRegisters = report('registration', 'GLEIF and the EU VAT check');
  reportRegisters('pending', 'Asking the company registers');
  const result = await check(payment, 'paygate', true) as EngineResult;   // registries are called live; only the public part is handed over
  const at = new Date().toISOString();
  const built = review(result, payment, at);
  const [identity, registration, , scan] = built.rows;
  reportRegisters(registration.tone === 'pass' ? 'complete' : 'warning', `Registration: ${registration.value.toLowerCase()}`, registration.evidence);
  const reportIdentity = report('identity', `Model (${engine.MODEL}) and code`);
  reportIdentity('pending', 'Matching the supplier to an official record');
  reportIdentity(identity.tone === 'pass' ? 'complete' : 'warning', `Supplier identity: ${identity.value.toLowerCase()}`, identity.evidence);
  if (result.brand) {
    const reportBrand = report('brand', `${result.brand.domain} and model (${engine.MODEL})`);
    reportBrand('pending', `Reading which companies ${result.brand.domain} names`);
    const names = result.brand.operators.map((company) => company.name).join(' and ');
    reportBrand(names ? 'complete' : 'warning', names ? `${result.brand.domain} is run by ${names}` : `${result.brand.domain} named no company`, [built.evidence.BRAND]);
  }
  const reportScan = report('privacy', 'Outbound scanner');
  reportScan('pending', 'Scanning outbound calls for private fields');
  reportScan(scan.tone === 'pass' ? 'complete' : 'warning', `Left treasury: ${scan.value.toLowerCase()}`, scan.evidence);

  for (const call of result.outbound) {
    if (call.status.startsWith('replayed') || call.status.startsWith('not sent')) {
      dispatch({ kind: 'local', source: call.to, label: `${cap(call.what)} · ${call.status}`, at: call.at });
      continue;
    }
    const isModel = call.to.startsWith('Model');
    const url = call.payload.replace(/^GET /, '');
    const body = isModel ? JSON.parse(call.payload) as { supplier_as_handed_to_you?: Record<string, string>; site?: string } : undefined;
    const handed = body?.supplier_as_handed_to_you;
    dispatch({ kind: 'outbound', source: call.to, label: `${cap(call.what)} · ${call.status}`, at: call.at,
      delivery: call.status.startsWith('sent') ? 'confirmed' : 'attempted',
      request: body ? { method: 'POST', url: `https://generativelanguage.googleapis.com/v1beta/models/${engine.MODEL}:generateContent`, body }
        : { method: 'GET', url },
      fields: handed ?? (body ? { site: body.site } : { lookup: url }),
      ...(handed ? { casePayload: handed as unknown as CasePayload } : {}) });
  }
  dispatch({ kind: 'local', source: 'Treasury', at, label: 'Vendor file and bank details compared' });
  dispatch({ kind: 'local', source: 'Treasury', at, label: `Gate (code) decided: ${result.verdict}` });

  // Compare what the model was handed with the previous run of this case, as long as the registry evidence is the same.
  const revision = JSON.stringify(['real', result.record?.id, result.record?.status, result.vies?.valid, result.vies?.name,
    result.brand?.operators.map((company) => company.name)]);
  const first = events.find((entry) => entry.casePayload);
  if (first?.casePayload && first.delivery === 'confirmed') {
    const previous = db.previousPayload(version.caseId, revision);
    first.comparisonState = previous ? 'available' : 'unavailable';
    if (previous) {
      const now = first.casePayload as unknown as Record<string, string>, before = previous.payload as unknown as Record<string, string>;
      const changed = [...new Set([...Object.keys(now), ...Object.keys(before)])].filter((key) => now[key] !== before[key]);
      first.comparison = { changed: changed as (keyof CasePayload)[], previous: previous.payload, previousVersionId: previous.versionId };
    }
  }
  const { evidence: _evidence, ...decided } = built;
  return db.saveRun({ id: runId, versionId: version.id, ...decided, events, progress,
    paygate: { verdict: result.verdict, visual: result.visual, handed: result.agent_saw, exposed: result.exposed, truth: result.truth, ms: result.ms } }, revision);
}

export function realActionDetails(run: Run): string[] {
  return {
    exception: run.explanation.map((item) => item.text),
    callback: ['Call the supplier on the number in the vendor file, not a number from the invoice or the email.', 'Payment remains held.'],
    owner: ['Ask the requester for proof of registration and a contact verified outside this invoice.', 'Payment remains held.'],
    queue: ['Returned to the approval queue. The authorised approver keeps the payment decision.'],
  }[run.action];
}
