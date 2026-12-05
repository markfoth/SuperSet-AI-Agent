'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  Activity, ArrowUpRight, BarChart3, Check, ChevronDown, ChevronRight, CircleAlert, ClipboardList,
  Ellipsis, Eye, FileText, Fingerprint, Globe, History, Landmark, LockKeyhole, PhoneCall, RotateCcw, Search, ShieldCheck,
} from 'lucide-react';
import type { ActionKind, CheckProgress, Desk, Destination, Evidence, LocalAction, ManualReview, PaymentDocument, Run, VerifyEvent, Version } from '../lib/types';
import type { CustomPayment } from '../lib/payments';
import { amountText, date, DisclosureList, Drawer, EvidenceCards, time } from './review-details';
import { ApprovalQueue, CustomPaymentForm, ManualDecisionForm, PaymentTracker } from './payment-tracker';

type Stage = 'tracker' | 'approvals' | 'payment' | 'checks' | 'decision';
type OpenDrawer = 'presenter' | 'evidence' | 'disclosure' | 'create' | 'document' | 'manual';
type Connection = { id: string; versionId: string };
const sessionKey = 'paygate-active-runs';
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

function rememberConnection(connection: Connection, remove = false) {
  try {
    const previous = JSON.parse(sessionStorage.getItem(sessionKey) ?? '[]') as Connection[];
    const remaining = previous.filter((entry) => entry.versionId !== connection.versionId);
    sessionStorage.setItem(sessionKey, JSON.stringify(remove ? remaining : [...remaining, connection]));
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
        {!pending && entry.evidence?.length && <div className="check-links"><button className="text-link check-evidence" onClick={() => open(entry.evidence!)}>{entry.checkId === 'trade_name' && entry.state === 'complete' ? 'View trade-name filing' : 'Evidence'} <ChevronRight size={14}/></button>
          {entry.evidence.filter((record) => record.url).map((record) => <a className="text-link check-evidence" key={record.id} href={record.url} target="_blank" rel="noreferrer">Open source <ArrowUpRight size={14}/></a>)}
        </div>}
      </div>
      <span className={`tag state ${tone}`}>{pending ? <><span className="pending-ring"/><span>In progress</span></> : entry.state === 'complete' ? <><Check size={15}/> Complete</> : <><CircleAlert size={15}/> {entry.state === 'unavailable' ? 'Unavailable' : 'Review finding'}</>}</span>
    </li>;
  })}</ul>;
}

export function ReviewDesk({ initial }: { initial: Desk }) {
  const [desk, setDesk] = useState(initial);
  const [selectedId, setSelectedId] = useState(() => openingVersion(initial).id);
  const [stage, setStage] = useState<Stage>('tracker');
  const [selectedPayments, setSelectedPayments] = useState<string[]>([]);
  const [batch, setBatch] = useState<string[]>([]);
  const [actingAs, setActingAs] = useState(initial.approvers[0]?.id ?? '');
  const [adminView, setAdminView] = useState(false);
  const [modal, setModal] = useState<OpenDrawer | null>(null);
  const [records, setRecords] = useState<Evidence[]>([]);
  const [busy, setBusy] = useState<'edit' | 'act' | 'reset' | 'create' | 'manual' | 'website' | null>(null);
  const [progressByVersion, setProgress] = useState<Record<string, CheckProgress[]>>({});
  const [running, setRunning] = useState<string[]>([]);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [retries, setRetry] = useState<Record<string, Connection | undefined>>({});
  const [reviewErrors, setReviewErrors] = useState<Record<string, string>>({});
  const [document, setDocument] = useState<PaymentDocument>();
  const documentRequest = useRef(0);
  const [recorded, setRecorded] = useState(false);
  const [amount, setAmount] = useState('');
  const [destination, setDestination] = useState<Destination>('submitted');
  const [resetConfirm, setResetConfirm] = useState(false);
  const active = useRef(new Map<string, Connection>());
  const heading = useRef<HTMLHeadingElement>(null);
  const actionSummary = useRef<HTMLDivElement>(null);
  const focusActionSummary = useRef(false);
  const focusStage = useRef(false);
  const version = desk.versions.find((item) => item.id === selectedId) ?? openingVersion(desk);
  const supplier = desk.cases.find((item) => item.id === version.caseId)!;
  const run = recorded ? desk.replay : desk.runs.find((item) => item.versionId === version.id);
  const actionRecord = run?.actionRecord;
  const versions = desk.versions.filter((item) => item.caseId === supplier.id);
  const retry = retries[version.id];
  const work = running.includes(version.id) || Boolean(retry);
  const progress = progressByVersion[version.id] ?? [];

  function go(next: Stage) {
    focusStage.current = true;
    setStage(next);
  }

  useEffect(() => {
    if (!focusStage.current) return;
    focusStage.current = false;
    (heading.current ?? window.document.querySelector<HTMLElement>('main h1'))?.focus({ preventScroll: true });
  }, [stage, selectedId]);

  useEffect(() => {
    if (!focusActionSummary.current || !actionRecord) return;
    focusActionSummary.current = false;
    actionSummary.current?.focus({ preventScroll: true });
  }, [actionRecord]);

  const connect = useCallback(async (connection: Connection) => {
    const id = connection.versionId;
    if (active.current.has(id)) return;
    active.current.set(id, connection);
    rememberConnection(connection);
    setRunning((old) => [...old, id]);
    setRetry((old) => ({ ...old, [id]: undefined }));
    setProgress((old) => ({ ...old, [id]: [] }));
    setReviewErrors((old) => ({ ...old, [id]: '' }));
    const receive = (event: Exclude<VerifyEvent, { type: 'error' }>) => {
      if (active.current.get(id) !== connection) return;
      if (event.type === 'progress' && event.value.versionId === id) {
        const step = event.value;
        if (connection.id !== step.runId) {
          connection.id = step.runId;
          rememberConnection(connection);
        }
        setProgress((old) => {
          const entries = old[id] ?? [];
          return entries.some((entry) => entry.runId === step.runId && entry.sequence === step.sequence) ? old : { ...old, [id]: [...entries, step] };
        });
      }
      if (event.type === 'result' && event.value.versionId === id) {
        const result = event.value;
        setDesk((old) => ({ ...old, runs: [result, ...old.runs.filter((entry) => entry.id !== result.id)] }));
      }
    };

    try {
      try { await readReview(connection, receive); }
      catch (failure) {
        if (failure instanceof DeskFailure) throw failure;
        await readReview(connection, receive);
      }
      rememberConnection(connection, true);
    } catch (failure) {
      if (failure instanceof DeskFailure) {
        rememberConnection(connection, true);
        setReviewErrors((old) => ({ ...old, [id]: failure.message }));
      } else {
        setRetry((old) => ({ ...old, [id]: connection }));
        setReviewErrors((old) => ({ ...old, [id]: 'The review connection dropped. Retry to resume this run.' }));
      }
    } finally {
      active.current.delete(id);
      setRunning((old) => old.filter((entry) => entry !== id));
    }
  }, []);

  useEffect(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(sessionKey) ?? '[]') as Connection[];
      for (const entry of saved) {
        if (initial.versions.some((item) => item.id === entry.versionId)) void connect(entry);
        else rememberConnection(entry, true);
      }
    } catch { /* Session storage is optional. */ }
  }, [connect, initial.versions]);

  function select(item: Version, fromAdmin = false) {
    setSelectedId(item.id);
    setAdminView(fromAdmin);
    setRecorded(false);
    setModal(null);
    setError('');
    go(active.current.has(item.id) || retries[item.id] || desk.runs.some((entry) => entry.versionId === item.id) ? 'checks' : 'payment');
  }

  function start(items: Version[], showChecks = false) {
    if (!items.length) return;
    if (showChecks) {
      setBatch(items.map((item) => item.id));
      select(items[0]);
      go('checks');
    }
    setSelectedPayments((old) => old.filter((id) => !items.some((item) => item.id === id)));
    for (const item of items) void connect(retries[item.id] ?? { id: crypto.randomUUID(), versionId: item.id });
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
      setError(`Enter a payment amount from ${amountText(1, supplier.currency)} to ${amountText(100_000_000_000, supplier.currency)}.`);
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
      setDesk(clean);
      setSelectedId(openingVersion(clean).id);
      setSelectedPayments([]);
      setBatch([]);
      setRetry({});
      setProgress({});
      setReviewErrors({});
      setRecorded(false);
      setModal(null);
      try { sessionStorage.removeItem(sessionKey); } catch { /* Optional. */ }
      go('tracker');
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(null); }
  }

  async function createPayment(input: CustomPayment) {
    setBusy('create');
    setError('');
    try {
      const created = await (await post({ operation: 'create', ...input })).json() as { version: Version; desk: Desk };
      setDesk((old) => ({ ...old, cases: created.desk.cases, versions: created.desk.versions }));
      setSelectedPayments((old) => [...old, created.version.id]);
      setModal(null);
      setNotice('Custom payment added to the tracker.');
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(null); }
  }

  async function openDocument() {
    const request = ++documentRequest.current;
    setError('');
    setDocument(undefined);
    setModal('document');
    try {
      const result = await (await post({ operation: 'document', versionId: version.id })).json() as PaymentDocument;
      if (request === documentRequest.current) setDocument(result);
    } catch (failure) { if (request === documentRequest.current) setError((failure as Error).message); }
  }

  async function manualDecision(state: 'approved' | 'declined', reason: string, callbackConfirmed: boolean) {
    setBusy('manual');
    setError('');
    try {
      const result = await (await post({ operation: 'manual', versionId: version.id, approverId: actingAs, state, reason, callbackConfirmed })).json() as ManualReview;
      setDesk((old) => ({ ...old, runs: old.runs.map((entry) => entry.versionId === version.id ? { ...entry, manualReview: result } : entry) }));
      setModal(null);
      setNotice(`Manual decision recorded: ${result.state}.`);
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(null); }
  }

  async function findWebsite() {
    if (!run || busy) return;
    setBusy('website');
    setError('');
    try {
      const result = await (await post({ operation: 'website', runId: run.id })).json() as Run;
      setDesk((old) => ({ ...old, runs: old.runs.map((entry) => entry.id === result.id ? { ...entry, website: result.website, events: result.events } : entry) }));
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

  const shownProgress = work ? progress : run?.progress ?? progress;
  const identity = run?.rows.find((row) => row.label === 'Supplier identity');
  const basis = run?.decision === 'ready' ? run.explanation.find((item) => item.evidenceIds.includes('BANK-REF')) ?? run.explanation[0] : run?.explanation[0];
  const filing = identity?.evidence.find((entry) => entry.details.some(([name]) => /filing id/i.test(name)));
  const filingId = filing?.details.find(([name]) => /filing id/i.test(name))?.[1];
  const subtitle = `Invoice name · ${supplier.invoiceName}`;
  const overview = stage === 'tracker' || stage === 'approvals';
  const trackerRows = desk.cases.map((item) => {
    const newest = desk.versions.find((entry) => entry.caseId === item.id)!;
    return { version: newest, supplier: item, run: desk.runs.find((entry) => entry.versionId === newest.id),
      active: running.includes(newest.id), interrupted: Boolean(retries[newest.id] || reviewErrors[newest.id]) };
  });
  const manual = run?.manualReview;
  const assigned = desk.approvers.find((person) => person.id === manual?.approverId);
  const latest = versions[0]?.id === version.id;
  const canDecide = adminView && latest && manual?.state === 'pending' && actingAs === manual.approverId;
  const publicWebsite = !recorded && (supplier.id === 'hummer' || supplier.id === 'colorado');

  return <>
    <header className="masthead"><div className="masthead-inner">
      <span className="wordmark"><BarChart3 size={25} aria-hidden="true"/>PAYGATE</span>
      <span className="workspace-label">Treasury workspace</span>
      <div className="masthead-end"><span className="simulation-tag">{recorded ? 'Recorded replay' : 'Simulated payments'}</span>
        {stage !== 'checks' && stage !== 'approvals' && !recorded && <button className="presenter" aria-label="Presenter tools" title="Presenter tools" onClick={openPresenter} disabled={!!busy || work}><Ellipsis size={23}/></button>}
      </div>
    </div></header>

    <main className="work-area">
      {stage !== 'tracker' && <nav className="breadcrumbs" aria-label="Case context"><button className="text-link" onClick={() => go('tracker')} disabled={!!busy}>Payment tracker</button>
        {adminView && !overview && <><span aria-hidden="true">/</span><button className="text-link" onClick={() => go('approvals')} disabled={!!busy}>Manual approvals</button></>}
        {!overview && <><span aria-hidden="true">/</span><strong>{supplier.legalName}</strong><span aria-hidden="true">/</span><span>{recorded ? 'Replay' : `Version ${version.number}`}</span></>}
      </nav>}
      {!overview && <nav className="stages" aria-label="Payment review stages">{(['payment', 'checks', 'decision'] as const).map((name) =>
        <button key={name} onClick={() => go(name)} aria-current={stage === name ? 'step' : undefined}
          disabled={!!busy || (name === 'decision' && (!run || work)) || (name === 'checks' && !run && !work && stage !== 'checks') || (recorded && name !== 'decision')}>
          {name === 'payment' ? 'Payment' : name === 'checks' ? 'Checks' : 'Decision'}</button>)}</nav>}
      <div className="sr-only" role="status">{stage === 'checks' ? (work ? progress.at(-1)?.text ?? 'Checking recipient' : run ? 'Checks complete. View the decision when ready.' : '') : notice}</div>
      {!modal && error && <p className="error" role="alert">{error}</p>}
      {stage === 'tracker' && <PaymentTracker rows={trackerRows} selected={selectedPayments} setSelected={setSelectedPayments} open={select}
        verify={(items) => start(items, true)} add={() => { setError(''); setModal('create'); }} approvals={() => go('approvals')} disabled={!!busy}/>}
      {stage === 'approvals' && <ApprovalQueue rows={trackerRows} approvers={desk.approvers} actingAs={actingAs} setActingAs={setActingAs} open={(item) => select(item, true)}/>}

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
          <footer className="sheet-footer"><button className="text-link" onClick={() => void openDocument()}><FileText size={18}/> View purchase order or receipt</button>
            {manual && manual.state !== 'pending' ? <button className="secondary" onClick={() => go('decision')}>View decision</button> :
              <button className="primary" onClick={() => start([version], true)} disabled={!!busy || work}><Search size={18}/> {work ? 'Checks in progress' : run ? 'Verify again' : 'Verify recipient'}</button>}
          </footer>
        </section>
      </>}

      {stage === 'checks' && <>
        <h1 ref={heading} tabIndex={-1}>{work ? 'Checking recipient' : 'Recipient checks'}</h1><p className="subtitle">{subtitle}</p>
        {batch.length > 1 && batch.includes(version.id) && <nav className="batch-runs" aria-label="Payments in this verification batch">
          {batch.map((id) => trackerRows.find((row) => row.version.id === id)).filter((row) => row !== undefined).map((row) =>
            <button className="secondary" aria-current={row.version.id === version.id ? 'true' : undefined} key={row.version.id} onClick={() => select(row.version)}>
              {row.supplier.invoiceName}<span>{row.active ? 'Checking' : row.interrupted ? 'Interrupted' : row.run ? 'Complete' : 'Waiting'}</span></button>)}
        </nav>}
        <section className="sheet checks-sheet" aria-label="Verification activity">
          {shownProgress.length || work ? <ProgressRows entries={shownProgress} open={showEvidence}/>
            : <ul className="check-list">{run?.rows.filter((row) => row.label !== 'Financial warning' || row.tone === 'warn').map((row) => <li className="check-row" key={row.label}>
              <span className="check-icon"><ShieldCheck size={19}/></span><div className="check-body"><strong>{row.label}</strong><span>{row.value}</span></div>
              <button className="text-link" onClick={() => openEvidence(row.evidence.map((entry) => entry.id))}>Evidence <ChevronRight size={15}/></button></li>)}</ul>}
        </section>
        {reviewErrors[version.id] && <p className="error" role="alert">{reviewErrors[version.id]}</p>}
        {!work && !run && reviewErrors[version.id] && <button className="primary next-action" onClick={() => start([version], true)}><RotateCcw size={17}/> Run checks again</button>}
        {retry && <button className="primary next-action" disabled={!!busy} onClick={() => void connect(retry)}><RotateCcw size={17}/> Retry</button>}
        {!work && run && <button className="primary next-action" onClick={() => go('decision')}>View decision <ChevronRight size={17}/></button>}
        {work && <p className="investigation">Sequential checks use a randomized 1–2 second minimum display time per check in this demo.</p>}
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
          <div className="decision-links"><button className="text-link" onClick={() => openEvidence()}><FileText size={17}/> Evidence</button><button className="text-link" onClick={() => setModal('disclosure')}><Eye size={18}/> What left treasury?</button>
            {!recorded && <button className="text-link" onClick={() => void openDocument()}><LockKeyhole size={16}/> PO / receipt</button>}</div>
        </section>

        {publicWebsite && <section className="sheet auxiliary-card" aria-label="Public company website"><h2><Globe size={18}/> Company website</h2>
          {run.website?.url ? <a className="text-link" href={run.website.url} target="_blank" rel="noreferrer">{new URL(run.website.url).hostname} <ArrowUpRight size={15}/></a>
            : <button className="text-link" onClick={() => void findWebsite()} disabled={!!busy || !desk.claudeConfigured}>{busy === 'website' ? 'Searching public sources…' : 'Find public website with Claude'}</button>}
          {run.website ? <p>{run.website.details[0]?.[1]}</p> : !desk.claudeConfigured ? <p>Claude is unavailable.</p> : <p>Website matches are leads for human review.</p>}
        </section>}

        {!recorded && manual && <section className="sheet auxiliary-card" aria-label="Manual approval"><h2>Manual approval</h2>
          <p>{assigned?.name} · {assigned?.role} · Demo account</p>
          <strong>{manual.state === 'pending' ? 'Awaiting manual decision' : manual.state === 'approved' ? 'Manually approved in demo' : 'Declined in demo'}</strong>
          {manual.reason && <p className="approval-reason">{manual.reason}</p>}
          {canDecide && <button className="secondary" onClick={() => { setError(''); setModal('manual'); }}>Record manual decision</button>}
          {!canDecide && latest && manual.state === 'pending' && <button className="text-link" onClick={() => go('approvals')}>Open manual approval queue <ChevronRight size={16}/></button>}
        </section>}

        {actionRecord && <div className="action-record" ref={actionSummary} tabIndex={-1}>
          <strong><Check size={19}/> {savedLabels[actionRecord.kind]}{(actionRecord.kind === 'callback' || actionRecord.kind === 'owner') && (!manual || manual.state === 'pending') && ' · Payment remains held'}</strong>
          {actionRecord.details.filter((detail) => detail !== 'Payment remains held.' && actionRecord.kind !== 'exception').map((detail) => <p key={detail}>{detail}</p>)}
        </div>}
        {!recorded && !actionRecord && (!manual || manual.state === 'pending') && <button className="primary next-action" onClick={() => void recordAction()} disabled={!!busy}>{run.action === 'callback' ? <PhoneCall size={18}/> : <ClipboardList size={18}/>} {actionLabels[run.action]}</button>}
        {recorded && <button className="text-link next-action" onClick={() => { setRecorded(false); go('tracker'); }}>Return to tracker <ChevronRight size={16}/></button>}
        <p className="investigation">{run.investigation}</p>
      </>}
    </main>

    {modal === 'evidence' && <Drawer title="Evidence" subtitle={recorded ? 'Recorded replay' : `${supplier.legalName} · Version ${version.number}`} close={() => setModal(null)}><EvidenceCards records={records}/></Drawer>}
    {modal === 'disclosure' && run && <Drawer title="What left treasury?" subtitle={recorded ? 'Recorded replay' : `${supplier.legalName} · Version ${version.number}`} close={() => setModal(null)}><DisclosureList events={run.events} replay={recorded} version={version} versions={versions}/></Drawer>}
    {modal === 'create' && <Drawer title="Create a payment" subtitle="Custom demo example" close={() => { if (!busy) { setModal(null); setError(''); } }}>
      {error && <p className="error" role="alert">{error}</p>}<CustomPaymentForm save={(input) => void createPayment(input)} busy={!!busy}/>
    </Drawer>}
    {modal === 'document' && <Drawer title={document?.kind ?? 'Payment document'} subtitle={`${supplier.legalName} · Version ${version.number}`}
      close={() => { documentRequest.current++; setModal(null); setError(''); }}>
      <p className="privacy-note"><LockKeyhole size={18}/> Private to the local workspace. This document is excluded from external checks.</p>
      {error ? <p className="error" role="alert">{error}</p> : document ? <div className="detail-card"><dl className="detail-fields">
        <div><dt>Document reference</dt><dd>{document.reference}</dd></div>
        <div><dt>Payment amount</dt><dd>{amountText(version.amountCents, supplier.currency)}</dd></div>
      </dl><h3 className="document-purpose">What is being paid for?</h3><p className="approval-reason">{document.purpose}</p></div> : <p role="status">Loading private document…</p>}
    </Drawer>}
    {modal === 'manual' && canDecide && <Drawer title="Record manual decision" subtitle={`${assigned?.name} · Demo approver account`}
      close={() => { if (!busy) { setModal(null); setError(''); } }}>
      {error && <p className="error" role="alert">{error}</p>}
      <ManualDecisionForm needsDestination={Boolean(run?.rows.some((row) => row.label === 'Payment destination' && row.tone !== 'pass'))} submit={(...args) => void manualDecision(...args)} busy={!!busy}/>
    </Drawer>}
    {modal === 'presenter' && <Drawer title="Presenter tools" subtitle={overview ? 'Treasury workspace' : `${supplier.legalName} · Version ${version.number}`} close={() => { if (!busy) { setModal(null); setError(''); } }}>
      {error && <p className="error" role="alert">{error}</p>}
      {!overview && <><form className="presenter-form" onSubmit={saveEdit}><h3>Edit simulated payment</h3>
        <p>Changes create a new payment version for verification.</p>
        <label htmlFor="demo-amount">Payment amount ({supplier.currency ?? 'USD'})</label><input id="demo-amount" inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)}/>
        <label htmlFor="demo-destination">Payment destination</label><div className="select-wrap"><select id="demo-destination" value={destination} onChange={(event) => setDestination(event.target.value as Destination)}>
          <option value="submitted">Submitted instructions</option>{supplier.verifiedDestination && <><option value="on_file">Account on file</option><option value="same_ending">Different account · same final four</option></>}
        </select><ChevronDown size={17}/></div>
        <button type="submit" className="primary" disabled={!!busy}>Apply changes</button>
      </form>
      <section className="presenter-section"><h3>Version history</h3><div className="selection-list">{versions.map((item) => {
        const oldRun = desk.runs.find((entry) => entry.versionId === item.id);
        return <button key={item.id} className={item.id === version.id ? 'selected' : undefined} disabled={!!busy} onClick={() => select(item)}>
          <span><strong>Version {item.number} · {amountText(item.amountCents, supplier.currency)}</strong><small>{oldRun?.actionRecord ? savedLabels[oldRun.actionRecord.kind] : oldRun ? outcomes[oldRun.decision] : 'Awaiting verification'}</small></span><ChevronRight size={18}/></button>;
      })}</div></section></>}
      <section className="presenter-section"><button className="text-link" disabled={!!busy} onClick={showReplay}><History size={18}/> Open recorded rules-only replay</button></section>
      <section className="presenter-section">{resetConfirm ? <><p>Clear simulated versions, custom payments, reviews and recorded actions?</p><div className="reset-buttons"><button className="secondary" onClick={() => void reset()} disabled={!!busy || !!running.length}>Confirm reset</button><button className="text-link" onClick={() => setResetConfirm(false)} disabled={!!busy}>Cancel</button></div></> : <button className="text-link" disabled={!!busy || !!running.length} onClick={() => setResetConfirm(true)}><RotateCcw size={17}/> Reset demo</button>}</section>
    </Drawer>}
  </>;
}
