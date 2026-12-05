import type { CaseCard, Destination, Version } from './types';

export interface Account { routing: string; number: string; verifiedAt?: string; }
export interface NameRecord {
  id: string;
  kind: 'approved_alias' | 'affiliate';
  name: string;
  entityId: string;
  sourceDate: string;
  expiresAt?: string;
}
export interface FinancialRecord {
  id: string;
  code: 'clear' | 'adverse';
  date: string;
  expiresAt: string;
  description: string;
}
export interface Supplier extends CaseCard {
  registry: 'synthetic' | 'colorado';
  requireTradeNameFiling?: boolean;
  initialAmount: number;
  trusted?: Account;
  submitted: Account;
  contact?: { name: string; phone: string };
  owner: string;
  nameEvidence?: NameRecord;
  requiresFinancial: boolean;
  financial?: FinancialRecord;
}

const trusted = { routing: '000112233', number: '910027418842', verifiedAt: '2026-11-18' };
const changed = { routing: '000112244', number: '725194583016' };
const supplierDefaults = {
  registry: 'synthetic', jurisdiction: 'US-CO', owner: 'Supplier Records Desk',
  trusted, submitted: trusted, requiresFinancial: false,
} as const;

export const suppliers: Supplier[] = [
  {
    ...supplierDefaults, id: 'hummer', legalName: 'Hummer Health Group, LLC',
    invoiceName: 'Denver Tent Company', entityId: '20191312652', registry: 'colorado', requireTradeNameFiling: true,
    category: 'Public identity demo', reference: 'INV-2026-1204-F', label: 'Simulated payment',
    description: 'Public Colorado filings paired with simulated supplier onboarding and payment details.', initialAmount: 230_000_000,
    submitted: changed, contact: { name: 'Riley Morgan (simulated)', phone: '+1 (303) 555-0147' },
    nameEvidence: { id: 'ID-ONBOARD', kind: 'approved_alias', name: 'Denver Tent Company', entityId: '20191312652', sourceDate: '2026-11-18' },
  },
  {
    ...supplierDefaults, id: 'acme', legalName: 'Acme Supply Partners LLC',
    invoiceName: 'Acme Industrial Supply', entityId: 'DEMO-CO-1001',
    category: 'Existing supplier', reference: 'INV-2026-1204-A', label: 'Synthetic invoice',
    description: 'Established supplier with updated payment instructions.', initialAmount: 230_000_000,
    submitted: changed, contact: { name: 'Riley Morgan', phone: '+1 (303) 555-0147' },
    nameEvidence: { id: 'ID-ALIAS', kind: 'approved_alias', name: 'Acme Industrial Supply', entityId: 'DEMO-CO-1001', sourceDate: '2026-09-14' },
  },
  {
    ...supplierDefaults, id: 'affiliate', legalName: 'Acme Supply Partners LLC',
    invoiceName: 'Acme Supply Partners West LLC', entityId: 'DEMO-CO-1001',
    category: 'Similar name', reference: 'INV-2026-1204-B', label: 'Synthetic invoice',
    description: 'A similarly named affiliate appears on the invoice.', initialAmount: 18_750_00,
    nameEvidence: { id: 'ID-AFFILIATE', kind: 'affiliate', name: 'Acme Supply Partners West LLC', entityId: 'DEMO-CO-1002', sourceDate: '2026-10-22' },
  },
  {
    ...supplierDefaults, id: 'colorado', legalName: 'PARK RESERVOIR COMPANY',
    invoiceName: 'PARK RESERVOIR COMPANY', entityId: '18961000001', registry: 'colorado',
    category: 'Public registry', reference: 'INV-2026-1204-C', label: 'Synthetic invoice',
    description: 'Public Colorado business record paired with a synthetic payment.', initialAmount: 9_800_00,
  },
  {
    ...supplierDefaults, id: 'advance', legalName: 'Juniper Materials LLC',
    invoiceName: 'Juniper Materials LLC', entityId: 'DEMO-CO-1003',
    category: 'Supplier advance', reference: 'ADV-2026-1204-D', label: 'Synthetic advance',
    description: 'Advance request with a supplier risk record.', initialAmount: 12_500_00, requiresFinancial: true,
    financial: { id: 'FIN-RISK', code: 'adverse', date: '2026-12-02', expiresAt: '2027-01-02T00:00:00Z', description: 'Treasury risk team recorded a missed covenant payment.' },
  },
  {
    ...supplierDefaults, id: 'new', legalName: 'Cedar Tooling LLC',
    invoiceName: 'Cedar Tooling LLC', entityId: 'DEMO-CO-1004', trusted: undefined,
    category: 'New payee', reference: 'INV-2026-1204-E', label: 'Synthetic invoice',
    description: 'First payment with no independently verified destination.', initialAmount: 6_400_00,
  },
];

export function supplierFor(id: string) {
  const supplier = suppliers.find((entry) => entry.id === id);
  if (!supplier) throw new Error('Unknown case.');
  return supplier;
}

export function caseCard(supplier: Supplier): CaseCard {
  const { id, legalName, invoiceName, jurisdiction, entityId, category, reference, label, description, custom } = supplier;
  return { id, legalName, invoiceName, jurisdiction, entityId, category, reference, label, description, custom, verifiedDestination: Boolean(supplier.trusted) };
}

export function demoAccount(supplier: Supplier, version: Pick<Version, 'destination'>): Account {
  const account = supplier.trusted;
  if (version.destination === 'on_file' && account) return account;
  if (version.destination === 'same_ending' && account) {
    return { routing: account.routing, number: `00721563${account.number.slice(-4)}` };
  }
  return supplier.submitted;
}

export const allowedDestinations: Destination[] = ['submitted', 'on_file', 'same_ending'];
