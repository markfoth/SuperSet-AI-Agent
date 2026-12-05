import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { suppliers } from './fixtures.ts';
import { realCases } from './real-cases.ts';
import type { RegistrySnapshot, TradeNameSnapshot } from './registry';
import type { Destination, LocalAction, Run, Version } from './types';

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
    `);
    this.transaction(() => this.seed());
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
      this.seed();
    });
  }

  private attachAction(run: Run): Run {
    const action = this.db.prepare('SELECT record FROM actions WHERE version_id = ? AND kind = ?').get(run.versionId, run.action);
    return action ? { ...run, actionRecord: JSON.parse(String(action.record)) as LocalAction } : run;
  }

  runs(): Run[] {
    return this.db.prepare('SELECT review FROM runs ORDER BY rowid DESC').all()
      .map((row) => this.attachAction(JSON.parse(String(row.review)) as Run));
  }

  run(id: string): Run | undefined {
    const row = this.db.prepare('SELECT review FROM runs WHERE id = ?').get(id);
    return row && this.attachAction(JSON.parse(String(row.review)) as Run);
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
      this.db.prepare('INSERT INTO runs VALUES (?, ?, ?, ?)').run(run.id, run.versionId, revision, JSON.stringify(run));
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
