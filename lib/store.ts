import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { suppliers, type Supplier } from './fixtures.ts';
import { approvers, customSupplier, demoDocument, type CustomPayment } from './payments.ts';
import { isRealCase, realCases, realDocument } from './real-cases.ts';
import type { RegistrySnapshot, TradeNameSnapshot } from './registry';
import type { Destination, Disclosure, Evidence, LocalAction, ManualReview, Run, Version } from './types';

export class DeskError extends Error {}

export class Store {
  private db: DatabaseSync;

  constructor(file = join(process.cwd(), '.paygate', 'desk.sqlite')) {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA busy_timeout = 3000;
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS versions (
        id TEXT PRIMARY KEY, case_id TEXT NOT NULL, number INTEGER NOT NULL,
        amount_cents INTEGER NOT NULL, destination TEXT NOT NULL, created_at TEXT NOT NULL,
        UNIQUE (case_id, number)
      );
      CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY, version_id TEXT NOT NULL REFERENCES versions(id) ON DELETE CASCADE,
        revision TEXT NOT NULL, review TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS actions (
        version_id TEXT NOT NULL REFERENCES versions(id) ON DELETE CASCADE,
        kind TEXT NOT NULL, record TEXT NOT NULL, PRIMARY KEY (version_id, kind)
      );
      CREATE TABLE IF NOT EXISTS registry_snapshots (
        entity_id TEXT PRIMARY KEY, retrieved_at TEXT NOT NULL, record TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS trade_name_snapshots (
        entity_id TEXT PRIMARY KEY, retrieved_at TEXT NOT NULL, record TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS custom_payments (id TEXT PRIMARY KEY, supplier TEXT NOT NULL, document TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS manual_reviews (
        version_id TEXT PRIMARY KEY REFERENCES versions(id) ON DELETE CASCADE,
        approver_id TEXT NOT NULL, state TEXT NOT NULL, reason TEXT, decided_at TEXT
      );
    `);
    this.transaction(() => {
      this.seed();
      const unassigned = this.db.prepare(`SELECT runs.version_id FROM runs
        JOIN (SELECT MAX(rowid) AS latest FROM runs GROUP BY version_id) last ON last.latest = runs.rowid
        LEFT JOIN manual_reviews manual ON manual.version_id = runs.version_id
        WHERE manual.version_id IS NULL AND json_extract(runs.review, '$.decision') IN ('hold', 'review')
        ORDER BY runs.rowid`).all();
      for (const row of unassigned) this.assignApproval(String(row.version_id));
    });
  }

  private transaction<T>(work: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  private seed() {
    const insert = this.db.prepare('INSERT OR IGNORE INTO versions VALUES (?, ?, 1, ?, ?, ?)');
    for (const supplier of [...suppliers, ...realCases]) insert.run(randomUUID(), supplier.id, supplier.initialAmount, 'submitted', new Date().toISOString());
  }

  private static versionFields = 'id, case_id AS caseId, number, amount_cents AS amountCents, destination, created_at AS createdAt';

  versions(): Version[] {
    return this.db.prepare(`SELECT ${Store.versionFields} FROM versions ORDER BY case_id, number DESC`).all()
      .map((row) => ({ ...row }) as unknown as Version);
  }

  version(id: string): Version {
    const version = this.db.prepare(`SELECT ${Store.versionFields} FROM versions WHERE id = ?`).get(id) as unknown as Version | undefined;
    if (!version) throw new DeskError('This payment version is unavailable. Reopen the desk and try again.');
    return { ...version };
  }

  suppliers(): Supplier[] {
    return [...suppliers, ...this.db.prepare('SELECT supplier FROM custom_payments ORDER BY rowid').all()
      .map((row) => JSON.parse(String(row.supplier)) as Supplier)];
  }

  supplier(id: string): Supplier {
    const seeded = suppliers.find((entry) => entry.id === id);
    if (seeded) return seeded;
    const row = this.db.prepare('SELECT supplier FROM custom_payments WHERE id = ?').get(id);
    if (!row) throw new DeskError('This payment is unavailable.');
    return JSON.parse(String(row.supplier)) as Supplier;
  }

  createPayment(input: CustomPayment): Version {
    return this.transaction(() => {
      const supplier = customSupplier(input);
      const document = { kind: input.kind, purpose: input.purpose, reference: input.reference };
      this.db.prepare('INSERT INTO custom_payments VALUES (?, ?, ?)').run(supplier.id, JSON.stringify(supplier), JSON.stringify(document));
      const id = randomUUID();
      this.db.prepare('INSERT INTO versions VALUES (?, ?, 1, ?, ?, ?)').run(id, supplier.id, input.amountCents, 'submitted', new Date().toISOString());
      return this.version(id);
    });
  }

  document(versionId: string) {
    const version = this.version(versionId);
    if (isRealCase(version.caseId)) return realDocument(version);
    const supplier = this.supplier(version.caseId);
    const row = this.db.prepare('SELECT document FROM custom_payments WHERE id = ?').get(supplier.id);
    return row ? JSON.parse(String(row.document)) as ReturnType<typeof demoDocument> : demoDocument(supplier);
  }

  edit(id: string, amountCents: number, destination: Destination): Version {
    return this.transaction(() => {
      const prior = this.version(id);
      if (prior.amountCents === amountCents && prior.destination === destination) return prior;
      const nextId = randomUUID();
      this.db.prepare(`INSERT INTO versions SELECT ?, case_id, MAX(number) + 1, ?, ?, ?
        FROM versions WHERE case_id = ? GROUP BY case_id`).run(nextId, amountCents, destination, new Date().toISOString(), prior.caseId);
      return this.version(nextId);
    });
  }

  reset() {
    this.transaction(() => {
      this.db.exec('DELETE FROM versions');
      this.db.exec('DELETE FROM custom_payments');
      this.seed();
    });
  }

  private attachAction(run: Run): Run {
    const action = this.db.prepare('SELECT record FROM actions WHERE version_id = ? AND kind = ?').get(run.versionId, run.action);
    const manualReview = this.manualReview(run.versionId);
    return { ...run, ...(action ? { actionRecord: JSON.parse(String(action.record)) as LocalAction } : {}), ...(manualReview ? { manualReview } : {}) };
  }

  manualReview(versionId: string): ManualReview | undefined {
    const row = this.db.prepare(`SELECT version_id AS versionId, approver_id AS approverId, state, reason, decided_at AS decidedAt
      FROM manual_reviews WHERE version_id = ?`).get(versionId);
    return row ? { ...row } as unknown as ManualReview : undefined;
  }

  private assignApproval(versionId: string) {
    const count = Number(this.db.prepare('SELECT COUNT(*) AS count FROM manual_reviews').get()?.count ?? 0);
    this.db.prepare("INSERT INTO manual_reviews (version_id, approver_id, state) VALUES (?, ?, 'pending')")
      .run(versionId, approvers[count % approvers.length].id);
  }

  decide(versionId: string, approverId: string, state: 'approved' | 'declined', reason: string, callbackConfirmed: boolean): ManualReview {
    return this.transaction(() => {
      const version = this.version(versionId);
      const latest = this.db.prepare('SELECT MAX(number) AS number FROM versions WHERE case_id = ?').get(version.caseId);
      if (latest?.number !== version.number) throw new DeskError('Open the latest payment version for manual approval.');
      const review = this.manualReview(versionId);
      if (!review || review.approverId !== approverId) throw new DeskError('Only the assigned demo approver can decide this payment.');
      if (review.state !== 'pending') return review;
      const last = this.db.prepare('SELECT review FROM runs WHERE version_id = ? ORDER BY rowid DESC LIMIT 1').get(versionId);
      const run = last && JSON.parse(String(last.review)) as Run;
      if (!run || run.decision === 'ready') throw new DeskError('This payment does not require a manual decision.');
      if (state === 'approved' && run.rows.some((row) => row.label === 'Payment destination' && row.tone !== 'pass') && !callbackConfirmed) {
        throw new DeskError('Confirm independent verification of the payment destination before approving.');
      }
      const auditReason = state === 'approved' && callbackConfirmed ? `${reason}\nIndependent destination verification attested by the demo approver.` : reason;
      this.db.prepare('UPDATE manual_reviews SET state = ?, reason = ?, decided_at = ? WHERE version_id = ?')
        .run(state, auditReason, new Date().toISOString(), versionId);
      return this.manualReview(versionId)!;
    });
  }

  runs(): Run[] {
    return this.db.prepare('SELECT review FROM runs ORDER BY rowid DESC').all()
      .map((row) => this.attachAction(JSON.parse(String(row.review)) as Run));
  }

  run(id: string): Run | undefined {
    const row = this.db.prepare('SELECT review FROM runs WHERE id = ?').get(id);
    return row && this.attachAction(JSON.parse(String(row.review)) as Run);
  }

  saveWebsite(id: string, evidence: Evidence, event?: Disclosure): Run {
    return this.transaction(() => {
      const run = this.run(id);
      if (!run) throw new DeskError('This verification is unavailable.');
      const updated = { ...run, website: evidence, events: event ? [...run.events, event] : run.events };
      this.db.prepare('UPDATE runs SET review = ? WHERE id = ?').run(JSON.stringify(updated), id);
      return updated;
    });
  }

  previousPayload(caseId: string, revision: string) {
    const row = this.db.prepare(`SELECT review, revision FROM runs JOIN versions ON versions.id = runs.version_id
      WHERE versions.case_id = ? ORDER BY runs.rowid DESC LIMIT 1`).get(caseId);
    if (!row || row.revision !== revision) return;
    const run = JSON.parse(String(row.review)) as Run;
    const payload = run.events.find((entry) => entry.kind === 'outbound' && entry.delivery !== 'attempted' && entry.casePayload)?.casePayload;
    return payload && { payload, versionId: run.versionId };
  }

  registrySnapshot(id: string): RegistrySnapshot | undefined {
    const row = this.db.prepare('SELECT record FROM registry_snapshots WHERE entity_id = ?').get(id);
    return row && JSON.parse(String(row.record)) as RegistrySnapshot;
  }

  saveRegistrySnapshot(record: RegistrySnapshot) {
    this.db.prepare(`INSERT INTO registry_snapshots VALUES (?, ?, ?)
      ON CONFLICT (entity_id) DO UPDATE SET retrieved_at = excluded.retrieved_at, record = excluded.record
      WHERE excluded.retrieved_at >= registry_snapshots.retrieved_at`).run(record.entityid, record.retrievedAt, JSON.stringify(record));
  }

  tradeNameSnapshot(id: string): TradeNameSnapshot | undefined {
    const row = this.db.prepare('SELECT record FROM trade_name_snapshots WHERE entity_id = ?').get(id);
    return row && JSON.parse(String(row.record)) as TradeNameSnapshot;
  }

  saveTradeNameSnapshot(record: TradeNameSnapshot) {
    this.db.prepare(`INSERT INTO trade_name_snapshots VALUES (?, ?, ?)
      ON CONFLICT (entity_id) DO UPDATE SET retrieved_at = excluded.retrieved_at, record = excluded.record
      WHERE excluded.retrieved_at >= trade_name_snapshots.retrieved_at`).run(record.entityid, record.retrievedAt, JSON.stringify(record));
  }

  saveRun(run: Run, revision: string): Run {
    return this.transaction(() => {
      this.version(run.versionId);
      const manualReview = this.manualReview(run.versionId);
      if (manualReview && manualReview.state !== 'pending') throw new DeskError('Create a new payment version before rechecking a decided payment.');
      this.db.prepare('INSERT INTO runs VALUES (?, ?, ?, ?)').run(run.id, run.versionId, revision, JSON.stringify(run));
      if (run.decision !== 'ready' && !manualReview) {
        this.assignApproval(run.versionId);
      } else if (run.decision === 'ready') {
        this.db.prepare("DELETE FROM manual_reviews WHERE version_id = ? AND state = 'pending'").run(run.versionId);
      }
      return this.attachAction(run);
    });
  }

  act(runId: string, makeRecord: (run: Run, version: Version) => LocalAction): LocalAction {
    return this.transaction(() => {
      const row = this.db.prepare('SELECT review FROM runs WHERE id = ?').get(runId);
      if (!row) throw new DeskError('Verify this payment version before taking action.');
      const run = JSON.parse(String(row.review)) as Run;
      const existing = this.attachAction(run).actionRecord;
      if (existing) return existing;
      const latest = this.db.prepare('SELECT id FROM runs WHERE version_id = ? ORDER BY rowid DESC LIMIT 1').get(run.versionId);
      if (latest?.id !== runId) throw new DeskError('Open the most recent review for this payment version.');
      const record = makeRecord(run, this.version(run.versionId));
      this.db.prepare('INSERT INTO actions VALUES (?, ?, ?)').run(run.versionId, record.kind, JSON.stringify(record));
      return record;
    });
  }
}
