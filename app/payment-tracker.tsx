'use client';

import { useState, type FormEvent } from 'react';
import { ArrowRight, CheckCircle2, ChevronRight, ClipboardCheck, ListChecks, Plus, ScanLine, Users } from 'lucide-react';
import type { Desk, Run, Version } from '../lib/types';
import type { CustomPayment } from '../lib/payments';
import { amountText } from './review-details';

export type TrackerRow = { version: Version; supplier: Desk['cases'][number]; run?: Run; active: boolean; interrupted: boolean };

function badge(row: TrackerRow) {
  const { run, active, interrupted } = row;
  if (active) return { label: 'Checking', tone: 'running' };
  if (interrupted) return { label: 'Connection interrupted', tone: 'attention' };
  if (!run) return { label: 'Awaiting verification', tone: '' };
  if (run.manualReview?.state === 'approved') return { label: 'Manually approved', tone: 'success' };
  if (run.manualReview?.state === 'declined') return { label: 'Declined', tone: 'attention' };
  if (run.manualReview?.state === 'pending') return { label: run.decision === 'hold' ? 'Held · Manual review' : 'Manual review', tone: 'attention' };
  if (run.decision === 'hold') return { label: 'Hold for callback', tone: 'attention' };
  if (run.decision === 'review') return { label: 'Needs treasury review', tone: 'attention' };
  return { label: run.actionRecord ? 'In approval queue' : 'Ready for approval', tone: 'success' };
}

export function PaymentTracker({ rows, selected, setSelected, open, verify, add, approvals, disabled }: {
  rows: TrackerRow[]; selected: string[]; setSelected: (ids: string[]) => void; open: (version: Version) => void;
  verify: (versions: Version[]) => void; add: () => void; approvals: () => void; disabled: boolean;
}) {
  const eligible = rows.filter((row) => !row.run && !row.active);
  const picked = eligible.filter((row) => selected.includes(row.version.id));
  const running = rows.filter((row) => row.active).length;
  const pending = rows.filter((row) => row.run?.manualReview?.state === 'pending').length;
  const allSelected = eligible.length > 0 && picked.length === eligible.length;
  return <>
    <div className="tracker-meta"><span><ListChecks size={17}/> Treasury operations</span><span className="tag">Local demo workspace</span></div>
    <div className="tracker-heading"><div><h1 id="tracker-title" tabIndex={-1}>Payment tracker</h1><p className="subtitle">Verify payments and follow them through approval.</p></div>
      <button className="primary" onClick={add} disabled={disabled}><Plus size={18}/> Create payment</button></div>
    <div className="tracker-stats" aria-label="Tracker summary">
      <div><span>Awaiting verification</span><strong>{eligible.length}</strong></div>
      <div><span>Checks in progress</span><strong>{running}</strong></div>
      <button onClick={approvals}><span><Users size={17}/> Manual approval queue <ChevronRight size={16}/></span><strong>{pending}</strong></button>
    </div>
    <section className="sheet tracker-sheet" aria-label="Payments">
      <div className="tracker-toolbar"><h2>Payments <small>{rows.length}</small></h2><div>
        <button className="secondary" onClick={() => verify(picked.map((row) => row.version))} disabled={!picked.length || disabled}><ScanLine size={17}/> Verify selected{picked.length ? ` (${picked.length})` : ''}</button>
        <button className="secondary" onClick={() => verify(eligible.map((row) => row.version))} disabled={!eligible.length || disabled}>Verify all</button>
      </div></div>
      <div className="tracker-scroll"><table className="tracker-table"><thead><tr>
        <th><input type="checkbox" aria-label="Select all payments awaiting verification" checked={allSelected} disabled={!eligible.length}
          onChange={() => setSelected(allSelected ? [] : eligible.map((row) => row.version.id))}/></th>
        <th scope="col">Payment</th><th scope="col">Amount</th><th scope="col">Status</th><th scope="col"><span className="sr-only">Actions</span></th>
      </tr></thead><tbody>{rows.map((row) => {
        const { supplier, version, run, active, interrupted } = row;
        const status = badge(row);
        return <tr key={version.id}>
          <td><input type="checkbox" aria-label={`Select ${supplier.invoiceName}`} disabled={Boolean(run) || active} checked={selected.includes(version.id) && !run && !active}
            onChange={(event) => setSelected(event.target.checked ? [...selected, version.id] : selected.filter((id) => id !== version.id))}/></td>
          <td><button className="payment-name" onClick={() => open(version)}>{supplier.invoiceName}</button><small>{supplier.reference} · Version {version.number}{supplier.custom ? ' · Custom' : ''}</small></td>
          <td className="tracker-amount">{amountText(version.amountCents, supplier.currency)}</td>
          <td><span className={`tag state ${status.tone}`}>{status.label}</span></td>
          <td><button className="text-link" onClick={() => active || run ? open(version) : verify([version])} disabled={disabled}>{run || active ? 'View' : interrupted ? 'Retry' : 'Verify'}<ChevronRight size={16}/></button></td>
        </tr>;
      })}</tbody></table></div>
      <div className="tracker-mobile">{rows.map((row) => { const status = badge(row); return <article key={row.version.id}>
        <input type="checkbox" aria-label={`Select ${row.supplier.invoiceName}`} disabled={Boolean(row.run) || row.active}
          checked={selected.includes(row.version.id) && !row.run && !row.active}
          onChange={(event) => setSelected(event.target.checked ? [...selected, row.version.id] : selected.filter((id) => id !== row.version.id))}/>
        <div><button className="payment-name" onClick={() => open(row.version)}>{row.supplier.invoiceName}</button>
          <p>{amountText(row.version.amountCents, row.supplier.currency)} · Version {row.version.number}</p><span className={`tag state ${status.tone}`}>{status.label}</span></div>
        <button className="text-link" aria-label={`${row.run || row.active ? 'View' : 'Verify'} ${row.supplier.invoiceName}`}
          onClick={() => row.active || row.run ? open(row.version) : verify([row.version])} disabled={disabled}><ChevronRight size={20}/></button>
      </article>; })}</div>
    </section>
  </>;
}

export function ApprovalQueue({ rows, approvers, actingAs, setActingAs, open }: {
  rows: TrackerRow[]; approvers: Desk['approvers']; actingAs: string; setActingAs: (id: string) => void; open: (version: Version) => void;
}) {
  const assigned = rows.filter((row) => row.run?.manualReview?.approverId === actingAs);
  const visible = [...assigned].sort((a, b) => Number(b.run?.manualReview?.state === 'pending') - Number(a.run?.manualReview?.state === 'pending'));
  return <>
    <h1 tabIndex={-1}>Manual approvals</h1><p className="subtitle">Flagged payments go to one of five simulated credit approvers.</p>
    <section className="sheet approval-team">
      <label htmlFor="approver-account"><Users size={18}/> Demo approver account</label>
      <select id="approver-account" value={actingAs} onChange={(event) => setActingAs(event.target.value)}>{approvers.map((person) => {
        const pending = rows.filter((row) => row.run?.manualReview?.approverId === person.id && row.run.manualReview.state === 'pending').length;
        return <option key={person.id} value={person.id}>{person.name} · {person.role} ({pending} pending)</option>;
      })}</select>
      <p>Account switching is simulated. All decisions stay in this demo.</p>
    </section>
    <section className="sheet approval-list" aria-label="Assigned payments">
      <h2>Assigned payments</h2>
      {!visible.length && <p>No payments are assigned to this account.</p>}
      {visible.map((row) => <button className="approval-row" key={row.version.id} onClick={() => open(row.version)}>
        <ClipboardCheck size={22}/><span><strong>{row.supplier.invoiceName}</strong><small>Version {row.version.number} · {amountText(row.version.amountCents, row.supplier.currency)}</small></span>
        <span className={`tag state ${badge(row).tone}`}>{badge(row).label}</span><ChevronRight size={17}/></button>)}
    </section>
  </>;
}

export function CustomPaymentForm({ save, busy }: { save: (input: CustomPayment) => void; busy: boolean }) {
  const [error, setError] = useState('');
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const amount = String(fields.get('amount')).trim().replace(/,/g, '');
    const amountCents = Math.round(Number(amount) * 100);
    if (!/^\d+(\.\d{1,2})?$/.test(amount) || amountCents < 1 || amountCents > 100_000_000_000) {
      setError('Enter an amount from $0.01 to $1,000,000,000.');
      return;
    }
    setError('');
    save({ supplierName: String(fields.get('supplier')), invoiceName: String(fields.get('invoice')), amountCents,
      scenario: fields.get('scenario') as CustomPayment['scenario'], purpose: String(fields.get('purpose')),
      reference: String(fields.get('reference')), kind: fields.get('document') as CustomPayment['kind'] });
  }
  return <form onSubmit={submit} className="presenter-form">
    <p>Create a simulated payment. Names, amounts and documents entered here stay in this local workspace.</p>
    {error && <p className="error" role="alert">{error}</p>}
    <label htmlFor="custom-supplier">Supplier name</label><input id="custom-supplier" name="supplier" required maxLength={120}/>
    <label htmlFor="custom-invoice">Name on invoice (optional)</label><input id="custom-invoice" name="invoice" maxLength={120}/>
    <label htmlFor="custom-amount">Payment amount (USD)</label><input id="custom-amount" name="amount" inputMode="decimal" required/>
    <label htmlFor="custom-scenario">Payment destination</label><select id="custom-scenario" name="scenario"><option value="match">Matches verified account</option><option value="changed">Changed bank details</option><option value="unverified">No verified account on file</option></select>
    <label htmlFor="custom-document">Document type</label><select id="custom-document" name="document"><option>Purchase order</option><option>Receipt</option></select>
    <label htmlFor="custom-reference">Document reference</label><input id="custom-reference" name="reference" placeholder="PO-1042" required maxLength={80}/>
    <label htmlFor="custom-purpose">What is being paid for?</label><textarea id="custom-purpose" name="purpose" rows={3} required maxLength={1200}/>
    <button className="primary" type="submit" disabled={busy}><Plus size={18}/> Add to tracker</button>
  </form>;
}

export function ManualDecisionForm({ needsDestination, submit, busy }: {
  needsDestination: boolean; submit: (state: 'approved' | 'declined', reason: string, callbackConfirmed: boolean) => void; busy: boolean;
}) {
  const [state, setState] = useState<'approved' | 'declined'>('approved');
  return <form className="presenter-form" onSubmit={(event) => {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    submit(state, String(fields.get('reason')), fields.get('callback') === 'on');
  }}>
    <label htmlFor="manual-decision">Decision</label><select value={state} id="manual-decision" onChange={(event) => setState(event.target.value as typeof state)}><option value="approved">Approve in demo</option><option value="declined">Decline in demo</option></select>
    {needsDestination && state === 'approved' && <label className="manual-attest"><input type="checkbox" name="callback" required/> I independently verified the payment destination in this simulation.</label>}
    <label htmlFor="manual-reason">Reason for decision</label><textarea id="manual-reason" name="reason" rows={4} maxLength={1000} required/>
    <button className="primary" disabled={busy}><CheckCircle2 size={18}/> Record decision <ArrowRight size={16}/></button>
  </form>;
}
