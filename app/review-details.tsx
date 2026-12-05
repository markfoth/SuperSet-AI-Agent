'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import { ArrowUpRight, ChevronRight, CircleAlert, Clock3, LockKeyhole, X } from 'lucide-react';
import type { CasePayload, Disclosure, Evidence, Version } from '../lib/types';

export const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
export const amountText = (cents: number, currency = 'USD') => new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(cents / 100);
const shortDate = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const timestamp = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'medium', timeZone: 'UTC' });
export const date = (value: string) => shortDate.format(new Date(value));
export const time = (value: string) => `${timestamp.format(new Date(value))} UTC`;

export function Drawer({ title, subtitle, close, children }: { title: string; subtitle?: string; close: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const panel = dialog.current;
    const opener = document.activeElement;
    panel?.showModal();
    return () => {
      panel?.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
      else document.querySelector<HTMLElement>('main h1')?.focus({ preventScroll: true });
    };
  }, []);

  return <dialog ref={dialog} className="drawer" aria-labelledby="drawer-title" onCancel={(event) => { event.preventDefault(); close(); }}
    onClick={(event) => { if (event.target === event.currentTarget) close(); }}>
    <section className="drawer-inner">
      <header className="drawer-title">
        <div>{subtitle && <p>{subtitle}</p>}<h2 id="drawer-title">{title}</h2></div>
        <button type="button" className="icon-button" aria-label="Close drawer" onClick={close}><X size={22}/></button>
      </header>
      {children}
    </section>
  </dialog>;
}

export function EvidenceCards({ records }: { records: Evidence[] }) {
  return <div className="evidence-list">{records.map((item) => <article className="detail-card" key={item.id}>
    <div className="detail-top"><h3>{item.source}</h3><span className="tag">{item.mode === 'Live' ? 'Live response' : item.mode === 'Synthetic' ? 'Synthetic record' : item.mode}</span></div>
    <dl className="detail-fields">
      <div><dt>Evidence reference</dt><dd><code>{item.id}</code></dd></div>
      {item.details.map(([label, value]) => <div key={`${label}-${value}`}><dt>{label}</dt><dd>{value}</dd></div>)}
      {item.sourceDate && <div><dt>Source date</dt><dd>{date(item.sourceDate)}</dd></div>}
      <div><dt>Retrieved</dt><dd><time dateTime={item.retrievedAt}>{time(item.retrievedAt)}</time></dd></div>
    </dl>
    {item.url && <a className="text-link" target="_blank" rel="noreferrer" href={item.url}>{item.id === 'CALL-REF' ? 'FBI guidance on payment changes' : 'Open official source'}<ArrowUpRight size={15}/></a>}
  </article>)}</div>;
}

function Comparison({ event, version, versions }: { event?: Disclosure; version: Version; versions: Version[] }) {
  if (!event?.comparison) return <div className="comparison neutral"><CircleAlert size={16}/> Comparison unavailable</div>;
  const count = event.comparison.changed.length;
  const previous = versions.find((item) => item.id === event.comparison?.previousVersionId);
  return <div className="comparison" data-changed={count > 0}>
    <span className="version-label">{previous ? `Version ${previous.number}` : 'Previous run'} / Version {version.number}</span>
    <strong>{count} case {count === 1 ? 'field' : 'fields'} changed</strong>
  </div>;
}

const businessLabels: Record<keyof CasePayload, string> = {
  expected_legal_name: 'Expected legal name', jurisdiction: 'Jurisdiction', name_check: 'Name comparison', destination_check: 'Destination check',
};
const readableValue = (value: string) => value.replaceAll('_', ' ').replace(/^./, (initial) => initial.toUpperCase());

export function DisclosureList({ events, replay, version, versions }: { events: Disclosure[]; replay: boolean; version: Version; versions: Version[] }) {
  const outbound = events.filter((entry) => entry.kind === 'outbound');
  const local = events.filter((entry) => entry.kind === 'local');
  const first = outbound.find((entry) => entry.casePayload && entry.delivery !== 'attempted');
  return <>
    <p className="drawer-copy">Compare the first case payload sent to the model in each run.</p>
    <Comparison event={first} version={version} versions={versions}/>
    {first?.casePayload && <section className="summary-fields"><h3>Business fields sent to {first.source}</h3><dl className="detail-fields">
      {(Object.keys(first.casePayload) as (keyof CasePayload)[]).map((key) => {
        const value = first.casePayload?.[key] ?? '';
        const changed = first.comparison?.changed.includes(key);
        return <div className={changed ? 'changed-field' : undefined} key={key}>
          <dt>{businessLabels[key] ?? key}{changed && <small><code>{key}</code></small>}</dt>
          <dd>{changed && `${readableValue(first.comparison!.previous[key] ?? 'not sent')} → `}{key.endsWith('_check') ? readableValue(value) : value}</dd>
        </div>;
      })}
    </dl></section>}
    <p className="privacy-note"><LockKeyhole size={18}/> Amount, account numbers and callback details stay inside treasury.</p>
    {replay && <p className="notice"><Clock3 size={17}/> Recorded replay. Opening it sends no requests.</p>}
    <details className="requests"><summary>View individual requests</summary>
    {outbound.length ? <div className="evidence-list">{outbound.map((entry, index) => <article className="detail-card" key={`${entry.at}-${index}`}>
      <div className="detail-top"><h3>{entry.source}</h3><span className="tag">{entry.delivery === 'attempted' ? 'Delivery unconfirmed' : 'Outbound'}</span></div>
      <p className="event-meta">{entry.label} · <time dateTime={entry.at}>{time(entry.at)}</time></p>
      {entry.fields && <dl className="detail-fields payload">{Object.entries(entry.fields).map(([key, value]) => <div key={key}
        className={entry.comparison?.changed.includes(key as keyof CasePayload) ? 'changed-field' : undefined}>
        <dt><code>{key}</code></dt><dd>{typeof value === 'string' ? value : JSON.stringify(value)}</dd>
      </div>)}</dl>}
      {entry.request && <details className="raw-request"><summary><ChevronRight size={16}/> Expanded request</summary>
        <pre>{`${entry.request.method} ${entry.request.url}${entry.request.body ? `\n\n${JSON.stringify(entry.request.body, null, 2)}` : ''}`}</pre>
      </details>}
    </article>)}</div> : <p className="drawer-copy">No outbound requests for this run.</p>}
    {local.length > 0 && <section className="local-events"><h3>Local checks</h3><ul>{local.map((entry, index) => <li key={`${entry.at}-${index}`}>{entry.label}<small>{time(entry.at)}</small></li>)}</ul></section>}
    </details>
  </>;
}
