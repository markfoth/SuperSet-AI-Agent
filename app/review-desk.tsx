'use client';

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  Activity, ArrowDownRight, ArrowUpRight, Building2, Check, ChevronDown, ChevronRight, CircleAlert, ClipboardList,
  Clock3, Eye, FileText, Fingerprint, History, Landmark, Layers3, LoaderCircle, LockKeyhole, Network,
  PhoneCall, RotateCcw, ScanLine, ShieldCheck, SlidersHorizontal, X,
} from 'lucide-react';
import type { ActionKind, Desk, Destination, DestinationCheck, Disclosure, Evidence, LocalAction, Run, VerifyEvent, Version } from '../lib/types';

const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2 });
const shortDate = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const timestamp = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit', timeZone: 'UTC', timeZoneName: 'short' });
const date = (value: string) => shortDate.format(new Date(value));
const actionLabels: Record<ActionKind, string> = { callback: 'Create callback task', owner: 'Escalate to record owner', exception: 'Open treasury exception', queue: 'Return to approval queue' };
const savedLabels: Record<ActionKind, string> = { callback: 'Callback task recorded', owner: 'Owner escalation recorded', exception: 'Treasury exception recorded', queue: 'Added to the demo approval queue' };
const outcomes = { hold: 'Hold for callback', review: 'Needs treasury review', ready: 'Ready for normal approval' };
const destinationLabels: Record<DestinationCheck, string> = { matches: 'Matches account on file', changed: 'Changed', no_verified_account: 'No verified account on file' };
const rowLabels = ['Supplier identity', 'Registration', 'Payment destination', 'Financial warning'];
const rowIcons = [Fingerprint, Landmark, Building2, Activity];

async function post(body: Record<string, unknown>) {
  const response = await fetch('/api/desk', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!response.ok) throw new Error((await response.json()).error || 'Treasury request failed.');
  return response;
}

async function readReview(id: string, onEvent: (event: VerifyEvent) => void) {
  const response = await post({ operation: 'verify', versionId: id });
  if (!response.body) throw new Error('Treasury did not return a review stream.');
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  let completed = false;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      const event = JSON.parse(line) as VerifyEvent;
      if (event.type === 'error') throw new Error(event.value);
      if (event.type === 'result') completed = true;
      onEvent(event);
    }
  }
  if (!completed) throw new Error('The review connection closed early. Verify again.');
}

function Drawer({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} className="drawer" aria-label={title} onCancel={(event) => { event.preventDefault(); close(); }} onClick={(event) => { if (event.target === event.currentTarget) close(); }}>
    <section className="drawer-inner">
      <div className="drawer-title"><h2>{title}</h2><button type="button" className="icon-button" aria-label="Close drawer" onClick={close}><X size={20}/></button></div>
      {children}
    </section>
  </dialog>;
}

function DisclosureEvent({ event }: { event: Disclosure }) {
  const comparison = event.comparison;
  return <div className="event">
    <div className="event-heading"><span className={event.kind === 'outbound' ? 'event-icon outbound' : 'event-icon'}>{event.kind === 'outbound' ? <ArrowUpRight size={16}/> : <LockKeyhole size={13}/>}</span>
      <div><strong>{event.label}</strong><small>{event.kind === 'outbound' ? `Sent to ${event.source}` : 'Local read · stayed in treasury'}</small><time dateTime={event.at} title={timestamp.format(new Date(event.at))}>{timestamp.format(new Date(event.at))}</time></div></div>
    {comparison && <div className={`comparison ${comparison.changed.length ? 'has-change' : ''}`}>
      <div><span>{comparison.changed.length ? <Activity size={14}/> : <Check size={14}/>}</span>{comparison.changed.length} case {comparison.changed.length === 1 ? 'field' : 'fields'} changed</div>
      {comparison.changed.map((key) => <p key={key}><code>{key}</code><br/>{comparison.previous[key]} <span aria-hidden="true">→</span> {event.casePayload?.[key]}</p>)}
    </div>}
    {event.fields && <dl className="payload">{Object.entries(event.fields).map(([key, value]) => <div key={key} className={comparison?.changed.some((item) => item === key) ? 'changed-field' : ''}><dt>{key}</dt><dd>{typeof value === 'string' ? value : JSON.stringify(value)}</dd></div>)}</dl>}
    {event.request && <details className="raw"><summary>Inspect request</summary><pre>{`${event.request.method} ${event.request.url}${event.request.body ? `\n\n${JSON.stringify(event.request.body, null, 2)}` : ''}`}</pre></details>}
  </div>;
}

export function ReviewDesk({ initial }: { initial: Desk }) {
  const [desk, setDesk] = useState(initial);
  const [selectedId, setSelectedId] = useState(initial.versions.find((version) => version.caseId === 'acme')!.id);
  const [busy, setBusy] = useState<'verify' | 'edit' | 'act' | 'reset' | null>(null);
  const [events, setEvents] = useState<Disclosure[]>([]);
  const [localCheck, setLocalCheck] = useState<DestinationCheck>();
  const [error, setError] = useState('');
  const [controls, setControls] = useState(false);
  const [history, setHistory] = useState(false);
  const [recorded, setRecorded] = useState(false);
  const [openedEvidence, setOpenedEvidence] = useState<Evidence[]>([]);
  const [amount, setAmount] = useState('');
  const [destination, setDestination] = useState<Destination>('submitted');
  const [resetConfirm, setResetConfirm] = useState(false);
  const version = desk.versions.find((item) => item.id === selectedId)!;
  const supplier = desk.cases.find((item) => item.id === version.caseId)!;
  const runs = desk.runs.filter((item) => item.versionId === version.id);
  const run = recorded ? desk.replay : runs[0];
  const activeRun = busy === 'verify' ? undefined : run;
  const visibleEvents = busy === 'verify' ? events : run?.events ?? [];
  const externalCount = visibleEvents.filter((event) => event.kind === 'outbound').length;
  const lookupEvidence = (ids: string[]) => activeRun?.rows.flatMap((row) => row.evidence).filter((item) => ids.includes(item.id)) ?? [];

  function select(id: string) {
    setSelectedId(id);
    setRecorded(false);
    setError('');
    setHistory(false);
    setLocalCheck(undefined);
  }

  async function verify() {
    setBusy('verify');
    setError('');
    setEvents([]);
    setLocalCheck(undefined);
    try {
      await readReview(version.id, (event) => {
        if (event.type === 'destination') setLocalCheck(event.value);
        if (event.type === 'disclosure') setEvents((previous) => [...previous, event.value]);
        if (event.type === 'result') setDesk((previous) => ({ ...previous, runs: [event.value, ...previous.runs] }));
      });
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(null); }
  }

  async function saveEdit(event: FormEvent) {
    event.preventDefault();
    setError('');
    const dollars = amount.trim().replace(/,/g, '');
    const cents = Math.round(Number(dollars) * 100);
    if (!/^\d+(\.\d{1,2})?$/.test(dollars) || cents < 1 || cents > 100_000_000_000) {
      setError('Enter a payment amount from $0.01 to $1,000,000,000.');
      return;
    }
    setBusy('edit');
    try {
      const updated = await (await post({ operation: 'edit', versionId: version.id, amountCents: cents, destination })).json() as Version;
      setDesk((old) => old.versions.some((item) => item.id === updated.id) ? old : { ...old, versions: [updated, ...old.versions] });
      select(updated.id);
      setControls(false);
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(null); }
  }

  async function recordAction() {
    if (!run || recorded) return;
    setError('');
    setBusy('act');
    try {
      const saved = await (await post({ operation: 'act', runId: run.id })).json() as LocalAction;
      setDesk((old) => ({ ...old, runs: old.runs.map((item) => item.versionId === run.versionId && item.action === saved.kind ? { ...item, actionRecord: saved } : item) }));
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(null); }
  }

  async function reset() {
    setError('');
    setBusy('reset');
    try {
      const clean = await (await post({ operation: 'reset' })).json() as Desk;
      setDesk(clean);
      select(clean.versions.find((item) => item.caseId === 'acme')!.id);
      setControls(false);
      setResetConfirm(false);
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(null); }
  }

  const openControls = () => {
    setAmount(String(version.amountCents / 100));
    setDestination(version.destination);
    setError('');
    setResetConfirm(false);
    setControls(true);
  };

  return <div className="desk">
    <header className="topbar">
      <div className="brand"><span className="brand-mark"><ShieldCheck size={23}/></span><strong>PAYGATE</strong></div>
      <span className="product-name">Treasury review desk</span>
      <div className="header-tools"><span className="sandbox"><span/> Simulation</span><button className="secondary" onClick={openControls} disabled={!!busy || recorded}><SlidersHorizontal size={16}/> Demo controls</button></div>
    </header>

    <div className="workspace">
      <aside className="rail" aria-label="Case list">
        <div className="rail-heading"><Layers3 size={17}/> Review cases <span>{desk.cases.length}</span></div>
        <nav>{desk.cases.map((item) => {
          const latest = desk.versions.find((entry) => entry.caseId === item.id)!;
          const current = desk.runs.find((entry) => entry.versionId === latest.id);
          return <button key={item.id} disabled={!!busy} className={`case ${supplier.id === item.id ? 'selected' : ''}`} onClick={() => select(latest.id)} aria-current={supplier.id === item.id ? 'true' : undefined}>
            <span className="case-type">{item.category}</span><span className="case-name">{item.id === 'colorado' ? 'Park Reservoir Company' : item.invoiceName}</span>
            {current && <span title={outcomes[current.decision]} className={`case-dot ${current.decision}`}/>}
          </button>;
        })}</nav>
        <div className="rail-foot"><LockKeyhole size={15}/><span>Private treasury workspace</span></div>
      </aside>

      <main className="review">
        <div className="case-topline"><span><FileText size={15}/> {supplier.reference}</span><span className="pill">{supplier.label}</span><button aria-label="Open version history" className="quiet version-button" onClick={() => setHistory(true)} disabled={!!busy}><History size={15}/> {recorded ? 'Replay' : `Version ${version.number}`} <ChevronDown size={14}/></button></div>
        <h1>{supplier.id === 'colorado' ? 'Park Reservoir Company' : supplier.invoiceName}</h1>
        <p className="supplier-line">Supplier record <strong>{supplier.legalName}</strong></p>

        <div className="payment"><div><span className="payment-label">Payment amount</span><div className="amount">{money.format((recorded ? 230_000_000 : version.amountCents) / 100)} <span>USD</span></div></div>
          {!recorded && <button className={activeRun ? 'secondary' : 'primary'} onClick={verify} disabled={!!busy}>{busy === 'verify' ? <LoaderCircle size={17} className="spin"/> : <ScanLine size={17}/>} {busy === 'verify' ? 'Verifying recipient' : activeRun ? 'Verify again' : 'Verify recipient'}</button>}
          {recorded && <button className="secondary" onClick={() => setRecorded(false)}>Return to desk</button>}
        </div>

        {recorded && <div className="replay"><History size={16}/> Recorded rules-only replay · original Acme example</div>}
        {error && !controls && <p className="error" role="alert">{error}</p>}
        <section className={`decision ${activeRun?.decision ?? 'pending'}`} aria-live="polite" aria-label="Treasury decision">
          <div className="decision-head"><span className="decision-icon">{activeRun?.decision === 'ready' ? <Check size={22}/> : activeRun?.decision === 'hold' ? <PhoneCall size={20}/> : activeRun?.decision === 'review' ? <CircleAlert size={22}/> : busy === 'verify' ? <LoaderCircle size={22} className="spin"/> : <ShieldCheck size={22}/>}</span>
            <div><span className="decision-kicker">Treasury decision</span><h2>{activeRun ? outcomes[activeRun.decision] : busy === 'verify' ? 'Checking evidence' : 'Awaiting verification'}</h2></div></div>
          {activeRun ? <div className="explanation">{activeRun.explanation.map((item) => <p key={item.text}>{item.text} <button className="citation" onClick={() => setOpenedEvidence(lookupEvidence(item.evidenceIds))} aria-label={`Evidence ${item.evidenceIds.join(', ')}`}>{item.evidenceIds.join(' · ')}</button></p>)}</div>
            : <p className="pending-copy">{busy === 'verify' ? (localCheck ? `Local destination check: ${destinationLabels[localCheck]}.` : 'Comparing the payment destination inside treasury.') : 'Verify the recipient to check supplier identity, registration and payment destination.'}</p>}
          {activeRun && <div className="decision-footer">
            <span className="investigation"><Network size={14}/> {activeRun.investigation}</span>
            {!recorded && !activeRun.actionRecord && <button className="primary" onClick={recordAction} disabled={!!busy}>{activeRun.action === 'callback' ? <PhoneCall size={16}/> : <ClipboardList size={16}/>} {actionLabels[activeRun.action]}</button>}
          </div>}
          {activeRun?.actionRecord && <div className="action-record"><strong><Check size={16}/> {savedLabels[activeRun.actionRecord.kind]}</strong>
            {activeRun.actionRecord.kind !== 'exception' && activeRun.actionRecord.details.map((item) => <p key={item}>{item}</p>)}
            <small>{timestamp.format(new Date(activeRun.actionRecord.createdAt))} · {activeRun.actionRecord.id.slice(0, 8)}</small></div>}
        </section>

        <section className="evidence-section" aria-label="Evidence checks">
          <div className="evidence-heading"><h2>Evidence checks</h2>{activeRun && <span><Clock3 size={13}/> {date(activeRun.checkedAt)}</span>}</div>
          <div className="evidence-list">{rowLabels.map((label, index) => {
            const row = activeRun?.rows[index];
            const Icon = rowIcons[index];
            return <button key={label} className="evidence-row" disabled={!row} onClick={() => row && setOpenedEvidence(row.evidence)}>
              <span className="row-icon"><Icon size={17}/></span><span className="row-title">{label}{row && <small>{row.detail}</small>}</span>
              <span className={`row-result ${row?.tone === 'warn' ? 'warning' : ''}`}>{row?.tone === 'pass' && <Check size={15}/>} {row?.tone === 'warn' && <CircleAlert size={15}/>} {row?.value ?? (index === 2 && localCheck ? destinationLabels[localCheck] : 'Pending')}</span>
              <ChevronRight size={16} className="row-chevron"/>
            </button>;
          })}</div>
        </section>
      </main>

      <aside className="disclosure" aria-label="What left treasury?">
        <div className="privacy-head"><span className="privacy-icon"><Eye size={21}/></span><div><h2>What left treasury?</h2><p>Request inspector</p></div></div>
        <div className="privacy-summary"><LockKeyhole size={17}/><p>Amount, bank details and callback contact stay inside treasury.</p></div>
        <div className="dispatch-title"><span>Request activity</span><span className="count">{externalCount} outbound</span></div>
        {(visibleEvents.length > 0) ? <div className="event-list">{visibleEvents.map((entry, index) => <DisclosureEvent key={index} event={entry}/>)}</div> : <div className="empty-disclosure"><ArrowDownRight size={21}/><strong>{busy === 'verify' ? 'Preparing review' : 'No requests for this version'}</strong><p>{busy === 'verify' ? 'Requests will appear here as they are dispatched.' : 'Outbound requests and local evidence reads appear here during verification.'}</p></div>}
        {visibleEvents.length > 0 && !visibleEvents.some((entry) => entry.casePayload) && <p className="disclosure-note">No Claude case payload to compare.{!desk.claudeConfigured && ' Claude is unconfigured.'}</p>}
      </aside>
    </div>

    {openedEvidence.length > 0 && <Drawer title="Evidence record" close={() => setOpenedEvidence([])}>{openedEvidence.map((item) => <article className="evidence-card" key={item.id}>
      <div className="evidence-card-top"><code>{item.id}</code><span className="pill">{item.mode}</span></div><h3>{item.source}</h3>
      <dl>{item.details.map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}
        {item.sourceDate && <div><dt>Source date</dt><dd>{date(item.sourceDate)}</dd></div>}<div><dt>Retrieved</dt><dd>{timestamp.format(new Date(item.retrievedAt))}</dd></div></dl>
      {item.url && <a target="_blank" rel="noreferrer" href={item.url}>{item.id === 'CALL-REF' ? 'FBI guidance on payment changes' : 'Open public registry source'}</a>}
    </article>)}</Drawer>}

    {controls && <Drawer title="Demo controls" close={() => { if (!busy) { setControls(false); setError(''); } }}>
      <p className="drawer-intro">Edit the synthetic payment to create a new version for review.</p>
      {error && <p className="error" role="alert">{error}</p>}
      <form className="demo-form" onSubmit={saveEdit}>
        <label htmlFor="demo-amount">Payment amount (USD)</label><input id="demo-amount" inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)}/>
        <label htmlFor="demo-destination">Payment destination</label><div className="select-wrap"><select id="demo-destination" value={destination} onChange={(event) => setDestination(event.target.value as Destination)}>
          <option value="submitted">Submitted instructions</option>{supplier.id !== 'new' && <><option value="on_file">Account on file</option><option value="same_ending">Different account · same final four</option></>}
        </select><ChevronDown size={16}/></div>
        <button type="submit" className="primary" disabled={!!busy}>Apply changes</button>
      </form>
      <div className="reset-area">{resetConfirm ? <><p>Clear demo versions, reviews and recorded actions?</p><button className="secondary" disabled={!!busy} onClick={reset}>Confirm reset</button> <button className="quiet" disabled={!!busy} onClick={() => setResetConfirm(false)}>Cancel</button></> : <button className="quiet" onClick={() => setResetConfirm(true)}><RotateCcw size={16}/> Reset demo</button>}</div>
    </Drawer>}

    {history && <Drawer title="Version history" close={() => setHistory(false)}><p className="drawer-intro">Reopen a payment version to see its review and next action.</p>
      <div className="version-list">{desk.versions.filter((item) => item.caseId === supplier.id).map((item) => {
        const previous = desk.runs.find((entry) => entry.versionId === item.id);
        return <button key={item.id} onClick={() => select(item.id)} className={item.id === selectedId && !recorded ? 'current' : ''}>
          <strong>Version {item.number} · {money.format(item.amountCents / 100)}</strong><span>{previous?.actionRecord ? savedLabels[previous.actionRecord.kind] : previous ? outcomes[previous.decision] : 'Awaiting verification'}</span></button>;
      })}</div>
      <button className="secondary replay-button" onClick={() => { select(desk.versions.find((item) => item.caseId === 'acme' && item.number === 1)!.id); setRecorded(true); }}><History size={16}/> Open recorded Acme replay</button>
    </Drawer>}
  </div>;
}
