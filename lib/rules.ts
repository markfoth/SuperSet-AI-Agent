import type { Account, Supplier } from './fixtures';
import type { Registration } from './registry';
import type { CasePayload, Clause, DestinationCheck, Evidence, Review } from './types';

export type Finding = 'exact_name' | 'approved_alias' | 'related_entity' | 'unresolved';

export function compareDestination(trusted: Account | undefined, submitted: Account): DestinationCheck {
  if (!trusted) return 'no_verified_account';
  return trusted.routing === submitted.routing && trusted.number === submitted.number ? 'matches' : 'changed';
}

export function casePayload(supplier: Supplier, destination: DestinationCheck): CasePayload {
  return { expected_legal_name: supplier.legalName, jurisdiction: supplier.jurisdiction,
    name_check: exactName(supplier) ? 'exact_name' : 'needs_alias_evidence', destination_check: destination };
}

const normalizeName = (value: string) => value.trim().toLowerCase().replace(/\s+/g, ' ');
const exactName = (supplier: Supplier) => normalizeName(supplier.invoiceName) === normalizeName(supplier.legalName);

export function factualFinding(supplier: Supplier): Finding {
  if (exactName(supplier)) return 'exact_name';
  const record = supplier.nameEvidence;
  if (!record || normalizeName(record.name) !== normalizeName(supplier.invoiceName)) return 'unresolved';
  if (record.kind === 'approved_alias' && record.entityId === supplier.entityId) return 'approved_alias';
  if (record.kind === 'affiliate' && record.entityId !== supplier.entityId) return 'related_entity';
  return 'unresolved';
}

export function validateFinding(supplier: Supplier, raw: unknown, supplied: Set<string>): Finding {
  if (exactName(supplier)) return 'exact_name';
  if (!raw || typeof raw !== 'object') return 'unresolved';
  const response = raw as Record<string, unknown>;
  const factual = factualFinding(supplier);
  const record = supplier.nameEvidence;
  if (!record || factual === 'unresolved' || response.finding_code !== factual
    || !['registration', 'name_evidence', 'financial_signal', 'none'].some((check) => check === response.next_check)
    || !Array.isArray(response.evidence_ids) || !response.evidence_ids.includes(record.id)
    || !response.evidence_ids.every((id) => typeof id === 'string' && supplied.has(id))) return 'unresolved';
  return factual;
}

const clause = (text: string, ...evidenceIds: string[]): Clause => ({ text, evidenceIds });
const mask = (value: string) => `•••• ${value.slice(-4)}`;

export function createReview(supplier: Supplier, submitted: Account, registration: Registration,
  finding: Finding, investigation: string, at: string): Review {
  const record = supplier.nameEvidence;
  const identity: Evidence = { id: record?.id ?? 'ID-MASTER', source: record ? 'Supplier onboarding record' : 'Treasury supplier master',
    mode: 'Synthetic', retrievedAt: at, sourceDate: record?.sourceDate,
    details: [['Invoice name', supplier.invoiceName], ['Expected legal entity', supplier.legalName], ['Expected entity ID', supplier.entityId]] };
  if (record) identity.details.push([record.kind === 'approved_alias' ? 'Approved trading name' : 'Common-ownership evidence', record.name], ['Evidence entity ID', record.entityId]);
  const identityText = {
    exact_name: `${supplier.invoiceName} matches the legal name in the supplier record.`,
    approved_alias: `${supplier.invoiceName} is an approved trading name of ${supplier.legalName}.`,
    related_entity: `${supplier.invoiceName} is an affiliate with a different entity ID. Treasury still needs to establish the recipient’s identity.`,
    unresolved: 'Treasury could not establish that the invoice name belongs to the expected legal entity.',
  }[finding];

  const destination = compareDestination(supplier.trusted, submitted);
  const bank: Evidence = { id: 'BANK-REF', source: 'Treasury verified destination record', mode: 'Synthetic', retrievedAt: at, sourceDate: supplier.trusted?.verifiedAt,
    details: [['Payment routing', mask(submitted.routing)], ['Payment account', mask(submitted.number)]] };
  if (supplier.trusted) bank.details.push(['Verified routing', mask(supplier.trusted.routing)], ['Verified account', mask(supplier.trusted.number)]);
  const contact: Evidence = { id: 'CALL-REF', source: 'Treasury supplier contact record', mode: 'Synthetic', retrievedAt: at,
    url: 'https://www.fbi.gov/how-we-can-help-you/common-frauds-and-scams/business-email-compromise',
    details: supplier.contact ? [['Trusted contact', supplier.contact.name], ['Callback number', supplier.contact.phone]] : [['Record owner', supplier.owner], ['Contact', 'No trusted contact on file']] };
  const financial = supplier.financial;
  const expiry = Date.parse(financial?.expiresAt ?? '');
  const fresh = financial && Number.isFinite(expiry) && Date.parse(at) <= expiry;
  const warning = financial?.code === 'adverse';
  const requiredFinancialMissing = supplier.requiresFinancial && !fresh;
  const finance: Evidence = { id: financial?.id ?? 'FIN-NONE', source: financial ? 'Synthetic treasury risk register' : 'Treasury evidence inventory',
    mode: 'Synthetic', retrievedAt: at, sourceDate: financial?.date,
    details: financial ? [['Signal', financial.description], ['Expires', financial.expiresAt]] : [['Assessment', 'No financial evidence on file']] };

  const identityPass = finding === 'exact_name' || finding === 'approved_alias';
  const exceptions: Clause[] = [];
  if (!identityPass) exceptions.push(clause(identityText, identity.id));
  if (registration.state !== 'pass') exceptions.push(clause(registration.reason, registration.evidence.id));
  if (destination === 'no_verified_account') exceptions.push(clause('There is no verified account on file for this supplier.', bank.id));
  if (warning) exceptions.push(clause(`Treasury recorded an adverse financial signal on ${financial.date}.`, finance.id));
  if (requiredFinancialMissing) exceptions.push(clause('This advance requires current financial evidence.', finance.id));

  const callback = destination === 'changed' ? [
    clause('The account on this payment differs from the one treasury verified.', bank.id),
    clause(supplier.contact ? 'Call the contact on the supplier record before progressing it.' : 'Ask the supplier record owner to provide a trusted callback contact.', contact.id),
  ] : [];
  const decision = exceptions.length ? 'review' : destination === 'changed' ? 'hold' : 'ready';
  const action = decision === 'review' ? 'exception' : decision === 'ready' ? 'queue' : supplier.contact ? 'callback' : 'owner';
  const explanation = decision === 'review' ? [...exceptions, ...callback] : [clause(identityText, identity.id), ...callback];
  if (decision === 'ready') explanation.push(clause('Registration checks passed and the payment matches the account treasury verified.', registration.evidence.id, bank.id));

  return { decision, action, explanation, investigation, checkedAt: at, rows: [
    { label: 'Supplier identity', value: identityPass ? (finding === 'approved_alias' ? 'Approved trading name' : 'Name matches supplier record') : 'Identity unresolved',
      detail: `${supplier.invoiceName} · ${supplier.entityId}`, tone: identityPass ? 'pass' : 'warn', evidence: [identity] },
    { label: 'Registration', value: registration.status ?? 'Registration unavailable',
      detail: `${supplier.registry === 'colorado' ? 'Colorado' : 'Synthetic register'} · ${supplier.entityId} · ${registration.evidence.retrievedAt.slice(0, 10)}`,
      tone: registration.state === 'pass' ? 'pass' : 'warn', evidence: [registration.evidence] },
    { label: 'Payment destination', value: { matches: 'Matches account on file', changed: 'Changed', no_verified_account: 'No verified account on file' }[destination],
      detail: `${mask(submitted.number)}${supplier.trusted ? ` · Verified ${supplier.trusted.verifiedAt}` : ''}`, tone: destination === 'matches' ? 'pass' : 'warn',
      evidence: destination === 'changed' ? [bank, contact] : [bank] },
    { label: 'Financial warning', value: warning ? 'Adverse signal' : fresh ? 'No warning on file' : 'Financial health not assessed',
      detail: financial ? `${financial.date} · ${finance.source}` : supplier.requiresFinancial ? 'Required for this advance' : 'Advisory for this invoice',
      tone: warning || requiredFinancialMissing ? 'warn' : 'neutral', evidence: [finance] },
  ] };
}
