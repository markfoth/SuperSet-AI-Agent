'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  Activity, BarChart3, Check, ChevronDown, ChevronRight, CircleAlert, ClipboardList,
  Ellipsis, Eye, FileText, Fingerprint, History, Landmark, LockKeyhole, PhoneCall, RotateCcw, Search, ShieldCheck,
} from 'lucide-react';
import type { ActionKind, CheckProgress, Desk, Destination, Evidence, LocalAction, Run, VerifyEvent, Version } from '../lib/types';
import { amountText, date, DisclosureList, Drawer, EvidenceCards, time } from './review-details';

type Stage = 'payment' | 'checks' | 'decision';
type OpenDrawer = 'cases' | 'presenter' | 'evidence' | 'disclosure';
type Connection = { id: string; versionId: string };
const sessionKey = 'paygate-active-run';
const actionLabels: Record<ActionKind, string> = { callback: 'Create callback task', owner: 'Escalate to record owner', exception: 'Open exception', queue: 'Return to approval queue' };
const savedLabels: Record<ActionKind, string> = { callback: 'Callback task created', owner: 'Owner escalation created', exception: 'Exception opened', queue: 'Returned to approval queue' };
const outcomes = { hold: 'Hold for callback', review: 'Needs treasury review', ready: 'Ready for normal approval' };
const openingVersion = (desk: Desk) => desk.versions.find((item) => item.caseId === 'hummer' && item.number === 1)
  ?? desk.versions.find((item) => item.caseId === desk.cases[0].id)!;

class DeskFailure extends Error {}

async function post(body: Record<string, unknown>) {
  const response = await fetch('/api/desk', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!response.ok) throw new DeskFailure((await response.json()).error || 'Treasury request failed.');
  return response;
}

async function readReview(connection: Connection, receive: (event: Exclude<VerifyEvent, { type: 'error' }>) => void) {
  const response = await post({ operation: 'verify', versionId: connection.versionId, runId: connection.id });
  if (!response.body) throw new Error('Treasury did not return a review stream.');
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  let complete = false;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines.filter(Boolean)) {
        const event = JSON.parse(line) as VerifyEvent;
        if (event.type === 'error') throw new DeskFailure(event.value);
        receive(event);
        if (event.type === 'result') complete = true;
      }
    }
  } finally { await reader.cancel().catch(() => {}); }
  if (!complete) throw new Error('The review connection closed early.');
}

function rememberConnection(connection?: Connection) {
  try {
    if (connection) sessionStorage.setItem(sessionKey, JSON.stringify(connection));
    else sessionStorage.removeItem(sessionKey);
  } catch { /* Session storage is optional. */ }
}

function ProgressRows({ entries, open }: { entries: CheckProgress[]; open: (records: Evidence[]) => void }) {
  const current = new Map<string, CheckProgress>();
  for (const entry of entries) current.set(entry.checkId, entry);
  if (!current.size) return <p className="check-empty">Waiting for the first check to start…</p>;
  return <ul className="check-list">{[...current.values()].map((entry) => {
    const pending = entry.state === 'pending';
    const tone = pending ? 'running' : entry.state === 'complete' ? 'success' : 'attention';
    const Icon = entry.checkId === 'registration' ? Landmark : entry.checkId === 'financial' ? Activity : entry.checkId === 'destination' ? LockKeyhole : Fingerprint;
    return <li className={`check-row ${tone}`} key={entry.checkId}>
      <span className="check-icon"><Icon size={20}/></span>
      <div className="check-body"><strong>{entry.text}</strong><span>{entry.source}</span>
        {!pending && <details className="check-details"><summary>Check details</summary>
          <p>Completed <time dateTime={entry.at}>{time(entry.at)}</time>{typeof entry.elapsedMs === 'number' && ` · ${entry.elapsedMs < 1000 ? `${entry.elapsedMs} ms` : `${(entry.elapsedMs / 1000).toFixed(1)} s`}`}</p>
        </details>}
        {!!entry.evidence?.length && <button className="text-link check-evidence" onClick={() => open(entry.evidence!)}>{entry.checkId === 'trade_name' && entry.state === 'complete' ? 'View trade-name filing' : 'Evidence'} <ChevronRight size={14}/></button>}
      </div>
      <span className={`tag state ${tone}`}>{pending ? <><span className="pending-ring"/><span>In progress</span></> : entry.state === 'complete' ? <><Check size={15}/> Complete</> : <><CircleAlert size={15}/> {entry.state === 'unavailable' ? 'Unavailable' : 'Review finding'}</>}</span>
    </li>;
  })}</ul>;
}

export function ReviewDesk({ initial }: { initial: Desk }) {
  const [desk, setDesk] = useState(initial);
  const [selectedId, setSelectedId] = useState(() => openingVersion(initial).id);
  const [stage, setStage] = useState<Stage>(() => initial.runs.some((run) => run.versionId === openingVersion(initial).id) ? 'decision' : 'payment');
  const [modal, setModal] = useState<OpenDrawer | null>(null);
  const [records, setRecords] = useState<Evidence[]>([]);
  const [busy, setBusy] = useState<'verify' | 'edit' | 'act' | 'reset' | null>(null);
  const [progress, setProgress] = useState<CheckProgress[]>([]);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [retry, setRetry] = useState<Connection>();
  const [recorded, setRecorded] = useState(false);
  const [amount, setAmount] = useState('');
  const [destination, setDestination] = useState<Destination>('submitted');
  const [resetConfirm, setResetConfirm] = useState(false);
  const active = useRef<Connection | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const actionSummary = useRef<HTMLDivElement>(null);
  const focusActionSummary = useRef(false);
  const focusStage = useRef(false);
  const version = desk.versions.find((item) => item.id === selectedId) ?? openingVersion(desk);
  const supplier = desk.cases.find((item) => item.id === version.caseId)!;
  const run = recorded ? desk.replay : desk.runs.find((item) => item.versionId === version.id);
  const actionRecord = run?.actionRecord;
  const versions = desk.versions.filter((item) => item.caseId === supplier.id);
  const work = busy === 'verify' || Boolean(retry);

  function go(next: Stage) {
    focusStage.current = true;
    setStage(next);
  }

  useEffect(() => {
    if (!focusStage.current) return;
    focusStage.current = false;
    heading.current?.focus({ preventScroll: true });
  }, [stage, selectedId]);

  useEffect(() => {
    if (!focusActionSummary.current || !actionRecord) return;
    focusActionSummary.current = false;
    actionSummary.current?.focus({ preventScroll: true });
  }, [actionRecord]);

  const connect = useCallback(async (connection: Connection) => {
    if (active.current) return;
    active.current = connection;
    rememberConnection(connection);
    setBusy('verify');
    setRetry(undefined);
    setProgress([]);
    setError('');
    setNotice('Checking recipient.');
    focusStage.current = true;
    setStage('checks');
    const receive = (event: Exclude<VerifyEvent, { type: 'error' }>) => {
      if (active.current !== connection) return;
      if (event.type === 'progress' && event.value.versionId === connection.versionId) {
        const step = event.value;
        if (connection.id !== step.runId) {
          connection.id = step.runId;
          rememberConnection(connection);
        }
        setProgress((old) => old.some((entry) => entry.runId === step.runId && entry.sequence === step.sequence) ? old : [...old, step]);
        setNotice(step.text);
      }
      if (event.type === 'result' && event.value.versionId === connection.versionId) {
        const result = event.value;
        setDesk((old) => ({ ...old, runs: [result, ...old.runs.filter((entry) => entry.id !== result.id)] }));
        setNotice(outcomes[result.decision]);
        focusStage.current = true;
        setStage('decision');
      }
    };

    try {
      try { await readReview(connection, receive); }
      catch (failure) {
        if (failure instanceof DeskFailure) throw failure;
        setNotice('Reconnecting to the current check.');
        await readReview(connection, receive);
      }
      rememberConnection();
    } catch (failure) {
      if (failure instanceof DeskFailure) {
        rememberConnection();
        setError(failure.message);
        focusStage.current = true;
        setStage('payment');
      } else {
        setRetry(connection);
        setError('The review connection dropped. Retry to resume this run.');
      }
    } finally {
      active.current = null;
      setBusy(null);
    }
  }, []);

  useEffect(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(sessionKey) ?? 'null') as Connection | null;
      if (saved && initial.versions.some((item) => item.id === saved.versionId)) {
        setSelectedId(saved.versionId);
        void connect(saved);
      } else if (saved) rememberConnection();
    } catch { rememberConnection(); }
  }, [connect, initial.versions]);

  function select(item: Version, data: Desk = desk) {
    setSelectedId(item.id);
    setRecorded(false);
    setModal(null);
    setError('');
    setRetry(undefined);
    setProgress([]);
    go(data.runs.some((entry) => entry.versionId === item.id) ? 'decision' : 'payment');
  }

  function openEvidence(ids?: string[]) {
    const all = run?.rows.flatMap((row) => row.label !== 'Financial warning' ? row.evidence
      : row.evidence.map((record): Evidence => ({ ...record, details: [['Finding', row.value], ...record.details] }))) ?? [];
    const chosen = ids ? all.filter((entry) => ids.includes(entry.id)) : all;
    showEvidence(chosen);
  }

  function showEvidence(chosen: Evidence[]) {
    if (!chosen.length) return;
    // Two rows can cite the same record (the registry record backs both identity and registration): show it once.
    setRecords(chosen.filter((entry, index) => chosen.findIndex((other) => other.id === entry.id) === index));
    setModal('evidence');
  }

  async function saveEdit(event: FormEvent) {
    event.preventDefault();
    const dollars = amount.trim().replace(/,/g, '');
    const cents = Math.round(Number(dollars) * 100);
    if (!/^\d+(\.\d{1,2})?$/.test(dollars) || cents < 1 || cents > 100_000_000_000) {
      setError('Enter a payment amount from $0.01 to $1,000,000,000.');
      return;
    }
    setError('');
    setBusy('edit');
    try {
      const updated = await (await post({ operation: 'edit', versionId: version.id, amountCents: cents, destination })).json() as Version;
      setDesk((old) => old.versions.some((item) => item.id === updated.id) ? old : { ...old, versions: [updated, ...old.versions] });
      select(updated);
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(null); }
  }

  async function recordAction() {
    if (!run || recorded || busy) return;
    setBusy('act');
    setError('');
    try {
      const saved = await (await post({ operation: 'act', runId: run.id })).json() as LocalAction;
      focusActionSummary.current = true;
      setDesk((old) => ({ ...old, runs: old.runs.map((item) => item.versionId === run.versionId && item.action === saved.kind ? { ...item, actionRecord: saved } : item) }));
      setNotice(saved.kind === 'callback' ? 'Callback task created. Payment remains held.' : savedLabels[saved.kind]);
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(null); }
  }

  async function reset() {
    setBusy('reset');
    setError('');
    try {
      const clean = await (await post({ operation: 'reset' })).json() as Desk;
      rememberConnection();
      setDesk(clean);
      select(openingVersion(clean), clean);
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(null); }
  }

  function openPresenter() {
    setAmount(String(version.amountCents / 100));
    setDestination(version.destination);
    setError('');
    setResetConfirm(false);
    setModal('presenter');
  }

  function showReplay() {
    const acme = desk.versions.find((item) => item.caseId === 'acme' && item.number === 1);
    if (!acme) return;
    select(acme);
    setRecorded(true);
    go('decision');
  }

  const shownProgress = progress.length && work ? progress : run?.progress ?? progress;
  const identity = run?.rows.find((row) => row.label === 'Supplier identity');
  const basis = run?.decision === 'ready' ? run.explanation.find((item) => item.evidenceIds.includes('BANK-REF')) ?? run.explanation[0] : run?.explanation[0];
  const filing = identity?.evidence.find((entry) => entry.details.some(([name]) => /filing id/i.test(name)));
  const filingId = filing?.details.find(([name]) => /filing id/i.test(name))?.[1];
  const subtitle = `Invoice name · ${supplier.invoiceName}`;

  return <>
    <header className="masthead"><div className="masthead-inner">
      <span className="wordmark"><BarChart3 size={25} aria-hidden="true"/>PAYGATE</span>
      <span className="workspace-label">Treasury workspace</span>
      <div className="masthead-end"><span className="simulation-tag">{recorded ? 'Recorded replay' : 'Simulated payment'}</span>
        {stage !== 'checks' && !recorded && <button className="presenter" aria-label="Presenter tools" title="Presenter tools" onClick={openPresenter} disabled={!!busy}><Ellipsis size={23}/></button>}
      </div>
    </div></header>

    <main className="work-area">
      <nav className="breadcrumbs" aria-label="Case context"><button className="text-link" onClick={() => setModal('cases')} disabled={work || !!busy}>Cases</button><span aria-hidden="true">/</span><strong>{supplier.legalName}</strong><span aria-hidden="true">/</span><span>{recorded ? 'Replay' : `Version ${version.number}`}</span></nav>
      <nav className="stages" aria-label="Payment review stages">{(['payment', 'checks', 'decision'] as const).map((name) =>
        <button key={name} onClick={() => go(name)} aria-current={stage === name ? 'step' : undefined}
          disabled={(name !== 'checks' && work) || (name !== 'payment' && !run && !work) || (recorded && name !== 'decision')}>
          {name === 'payment' ? 'Payment' : name === 'checks' ? 'Checks' : 'Decision'}</button>)}</nav>
      <div className="sr-only" role="status">{notice}</div>
      {!modal && error && <p className="error" role="alert">{error}</p>}

      {stage === 'payment' && <>
        <h1 ref={heading} tabIndex={-1}>Review payment</h1>
        <p className="subtitle">{run ? 'Recipient verification complete' : 'Awaiting recipient verification'}</p>
        <section className="sheet invoice-sheet" aria-label="Supplier invoice">
          <header className="sheet-heading"><span className="feature-icon"><FileText size={21}/></span><h2>Supplier invoice</h2></header>
          <dl className="invoice-fields">
            <div><dt>Supplier on file</dt><dd className="supplier-name">{supplier.legalName}</dd></div>
            <div className="amount-field"><dt>Payment amount</dt><dd className="amount">{amountText(version.amountCents, supplier.currency)}</dd></div>
            {supplier.invoiceName !== supplier.legalName && <div><dt>Invoice trading name</dt><dd>{supplier.invoiceName}</dd></div>}
            <div><dt>Payment type</dt><dd>{supplier.category === 'Supplier advance' ? 'Supplier advance' : 'Supplier invoice'}</dd></div>
          </dl>
          <footer className="sheet-footer"><span className="inline-note"><LockKeyhole size={16}/> The payment amount stays in treasury.</span>
            <button className="primary" onClick={() => void connect({ id: crypto.randomUUID(), versionId: version.id })} disabled={!!busy}><Search size={18}/> {run ? 'Verify again' : 'Verify recipient'}</button>
          </footer>
        </section>
      </>}

      {stage === 'checks' && <>
        <h1 ref={heading} tabIndex={-1}>{work ? 'Checking recipient' : 'Recipient checks'}</h1><p className="subtitle">{subtitle}</p>
        <section className="sheet checks-sheet" aria-label="Verification activity">
          {shownProgress.length || work ? <ProgressRows entries={shownProgress} open={showEvidence}/>
            : <ul className="check-list">{run?.rows.filter((row) => row.label !== 'Financial warning' || row.tone === 'warn').map((row) => <li className="check-row" key={row.label}>
              <span className="check-icon"><ShieldCheck size={19}/></span><div className="check-body"><strong>{row.label}</strong><span>{row.value}</span></div>
              <button className="text-link" onClick={() => openEvidence(row.evidence.map((entry) => entry.id))}>Evidence <ChevronRight size={15}/></button></li>)}</ul>}
        </section>
        {retry && <button className="primary next-action" disabled={!!busy} onClick={() => void connect(retry)}><RotateCcw size={17}/> Retry</button>}
        {!work && run && <button className="text-link next-action" onClick={() => go('decision')}>View decision <ChevronRight size={17}/></button>}
      </>}

      {stage === 'decision' && run && <>
        {recorded && <p className="notice"><History size={17}/> Recorded rules-only replay · original Acme simulation</p>}
        <h1 ref={heading} tabIndex={-1}>{outcomes[run.decision]}</h1><p className="subtitle">{supplier.invoiceName}</p>
        <section className={`decision-reason ${run.decision}`} aria-label="Reason for decision">
          <span className="decision-icon">{run.decision === 'ready' ? <Check size={23}/> : <CircleAlert size={23}/>}</span>
          <div>{run.decision === 'hold' ? <><h2>Payment destination changed</h2><p>The destination differs from treasury’s verified account.</p></> : <p>{basis?.text}</p>}
            {run.decision === 'review' && run.explanation.slice(1).map((reason) => <p className="additional-reason" key={reason.text}>{reason.text}</p>)}
            {run.decision === 'hold' && <small>{run.action === 'owner' ? 'Ask the record owner for a verified callback contact.' : 'Call the contact on the supplier record before progressing the payment.'}</small>}
          </div>
        </section>

        <section className="sheet decision-evidence" aria-label="Decision evidence">
          <div className={`identity-summary${identity?.tone === 'pass' ? ' matched' : ''}`}><span className="feature-icon">{identity?.tone === 'pass' ? <Check size={21}/> : <Fingerprint size={21}/>}</span><div>
            <h2>{identity?.tone === 'pass' ? 'Supplier name matched' : identity?.value ?? 'Supplier identity'}</h2>
            {filing && identity?.tone === 'pass' ? <p>The Colorado filing links the invoice name to the supplier on file.</p> : <p>{identity?.detail}</p>}
            {filing && filingId && <button className="text-link filing-link" onClick={() => openEvidence([filing.id])}>Trade-name filing {filingId}{filing.sourceDate && ` · ${date(filing.sourceDate)}`}<ChevronRight size={16}/></button>}
          </div></div>
          <div className="decision-links"><button className="text-link" onClick={() => openEvidence()}><FileText size={17}/> Evidence</button><button className="text-link" onClick={() => setModal('disclosure')}><Eye size={18}/> What left treasury?</button></div>
        </section>

        {actionRecord && <div className="action-record" ref={actionSummary} tabIndex={-1}>
          <strong><Check size={19}/> {savedLabels[actionRecord.kind]}{(actionRecord.kind === 'callback' || actionRecord.kind === 'owner') && ' · Payment remains held'}</strong>
          {actionRecord.details.filter((detail) => detail !== 'Payment remains held.' && actionRecord.kind !== 'exception').map((detail) => <p key={detail}>{detail}</p>)}
        </div>}
        {!recorded && !actionRecord && <button className="primary next-action" onClick={() => void recordAction()} disabled={!!busy}>{run.action === 'callback' ? <PhoneCall size={18}/> : <ClipboardList size={18}/>} {actionLabels[run.action]}</button>}
        {recorded && <button className="text-link next-action" onClick={() => select(openingVersion(desk))}>Return to desk <ChevronRight size={16}/></button>}
        <p className="investigation">{run.investigation}</p>
      </>}
    </main>

    {modal === 'evidence' && <Drawer title="Evidence" subtitle={recorded ? 'Recorded replay' : `${supplier.legalName} · Version ${version.number}`} close={() => setModal(null)}><EvidenceCards records={records}/></Drawer>}
    {modal === 'disclosure' && run && <Drawer title="What left treasury?" subtitle={recorded ? 'Recorded replay' : `${supplier.legalName} · Version ${version.number}`} close={() => setModal(null)}><DisclosureList events={run.events} replay={recorded} version={version} versions={versions}/></Drawer>}
    {modal === 'cases' && <Drawer title="Cases" subtitle="Simulated payments" close={() => setModal(null)}><div className="selection-list">
      {desk.cases.map((item) => {
        const latest = desk.versions.find((entry) => entry.caseId === item.id)!;
        return <button key={item.id} className={item.id === supplier.id ? 'selected' : undefined} onClick={() => select(latest)}>
          <span><strong>{item.invoiceName}</strong><small>{item.description}</small></span><ChevronRight size={18}/></button>;
      })}
    </div></Drawer>}
    {modal === 'presenter' && <Drawer title="Presenter tools" subtitle={`${supplier.legalName} · Version ${version.number}`} close={() => { if (!busy) { setModal(null); setError(''); } }}>
      {error && <p className="error" role="alert">{error}</p>}
      <form className="presenter-form" onSubmit={saveEdit}><h3>Edit simulated payment</h3>
        <p>Changes create a new payment version for verification.</p>
        <label htmlFor="demo-amount">Payment amount ({supplier.currency ?? 'USD'})</label><input id="demo-amount" inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)}/>
        <label htmlFor="demo-destination">Payment destination</label><div className="select-wrap"><select id="demo-destination" value={destination} onChange={(event) => setDestination(event.target.value as Destination)}>
          <option value="submitted">Submitted instructions</option>{supplier.id !== 'new' && <><option value="on_file">Account on file</option><option value="same_ending">Different account · same final four</option></>}
        </select><ChevronDown size={17}/></div>
        <button type="submit" className="primary" disabled={!!busy}>Apply changes</button>
      </form>
      <section className="presenter-section"><h3>Version history</h3><div className="selection-list">{versions.map((item) => {
        const oldRun = desk.runs.find((entry) => entry.versionId === item.id);
        return <button key={item.id} className={item.id === version.id ? 'selected' : undefined} disabled={!!busy} onClick={() => select(item)}>
          <span><strong>Version {item.number} · {amountText(item.amountCents, supplier.currency)}</strong><small>{oldRun?.actionRecord ? savedLabels[oldRun.actionRecord.kind] : oldRun ? outcomes[oldRun.decision] : 'Awaiting verification'}</small></span><ChevronRight size={18}/></button>;
      })}</div></section>
      <section className="presenter-section"><button className="text-link" disabled={!!busy} onClick={showReplay}><History size={18}/> Open recorded rules-only replay</button></section>
      <section className="presenter-section">{resetConfirm ? <><p>Clear simulated versions, reviews and recorded actions?</p><div className="reset-buttons"><button className="secondary" onClick={() => void reset()} disabled={!!busy}>Confirm reset</button><button className="text-link" onClick={() => setResetConfirm(false)} disabled={!!busy}>Cancel</button></div></> : <button className="text-link" disabled={!!busy} onClick={() => setResetConfirm(true)}><RotateCcw size={17}/> Reset demo</button>}</section>
    </Drawer>}
  </>;
}
