import { randomUUID } from 'node:crypto';
import type { Supplier } from './fixtures';
import type { Approver, PaymentDocument } from './types';

export const approvers: Approver[] = [
  { id: 'chen', name: 'Maya Chen', role: 'Credit Approval Lead' },
  { id: 'roberts', name: 'Theo Roberts', role: 'Credit Risk Manager' },
  { id: 'okafor', name: 'Amara Okafor', role: 'Senior Credit Analyst' },
  { id: 'patel', name: 'Nikhil Patel', role: 'Treasury Controls Analyst' },
  { id: 'santos', name: 'Elena Santos', role: 'Credit Operations Manager' },
];

const documents: Record<string, string> = {
  hummer: 'Fabrication, delivery and installation of temporary event tents for a simulated regional events programme.',
  acme: 'Quarterly supply of workshop consumables, protective equipment and facility maintenance materials.',
  affiliate: 'Replacement pumps and mounting hardware for planned maintenance at the west distribution site.',
  colorado: 'Annual simulated reservoir maintenance and water infrastructure assessment.',
  advance: 'Advance for a scheduled delivery of construction aggregates and site materials.',
  new: 'Trial order for precision cutting tools and replacement machine fixtures.',
};

export function demoDocument(supplier: Supplier): PaymentDocument {
  return { kind: supplier.id === 'new' ? 'Receipt' : 'Purchase order', reference: `${supplier.id === 'new' ? 'RCPT' : 'PO'}-${supplier.reference.split('-').at(-1)}`,
    purpose: documents[supplier.id] ?? 'Custom simulated payment.' };
}

export interface CustomPayment {
  supplierName: string;
  invoiceName: string;
  amountCents: number;
  scenario: 'match' | 'changed' | 'unverified';
  purpose: string;
  reference: string;
  kind: PaymentDocument['kind'];
}

export function customSupplier(input: CustomPayment): Supplier {
  const id = randomUUID();
  const trusted = { routing: '000112233', number: '910027418842', verifiedAt: new Date().toISOString().slice(0, 10) };
  return { id, legalName: input.supplierName, invoiceName: input.invoiceName || input.supplierName,
    jurisdiction: 'US-CO', entityId: `DEMO-${id.slice(0, 8)}`, category: 'Custom payment', reference: `SIM-${id.slice(0, 8)}`,
    label: 'Simulated payment', description: 'Locally created example.', custom: true, registry: 'synthetic', initialAmount: input.amountCents,
    owner: 'Supplier Records Desk', requiresFinancial: false, trusted: input.scenario === 'unverified' ? undefined : trusted,
    submitted: input.scenario === 'match' ? trusted : { routing: '000112244', number: '725194583016' },
    contact: input.scenario === 'unverified' ? undefined : { name: 'Riley Morgan (simulated)', phone: '+1 (303) 555-0147' },
  };
}
