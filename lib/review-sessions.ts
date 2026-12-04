import { randomUUID } from 'node:crypto';
import { store, verify } from './service.ts';
import { DeskError, type Store } from './store.ts';
import type { Run, VerifyEvent } from './types';

type Listener = (event: VerifyEvent) => void;
type RunReview = (versionId: string, emit: Listener, runId: string) => Promise<Run>;

export class ReviewSession {
  private events: VerifyEvent[] = [];
  private listeners = new Set<Listener>();
  readonly id: string;
  readonly versionId: string;
  finishedAt?: number;

  constructor(id: string, versionId: string) {
    this.id = id;
    this.versionId = versionId;
  }

  publish(event: VerifyEvent) {
    this.events.push(event);
    const terminal = event.type === 'result' || event.type === 'error';
    if (terminal) this.finishedAt = Date.now();
    for (const listener of this.listeners) {
      try { listener(event); }
      catch { this.listeners.delete(listener); }
    }
    if (terminal) this.listeners.clear();
  }

  subscribe(listener: Listener) {
    for (const event of this.events) listener(event);
    if (this.finishedAt === undefined) this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

export class ReviewSessions {
  private sessions = new Map<string, ReviewSession>();
  private active = new Map<string, ReviewSession>();
  private db: Pick<Store, 'version' | 'run'>;
  private runReview: RunReview;

  constructor(db: Pick<Store, 'version' | 'run'>, runReview: RunReview) {
    this.db = db;
    this.runReview = runReview;
  }

  open(versionId: string, requestedId: string = randomUUID()): ReviewSession {
    this.db.version(versionId);
    const cutoff = Date.now() - 15 * 60 * 1000;
    for (const [id, session] of this.sessions) {
      if (session.finishedAt !== undefined && session.finishedAt < cutoff) this.sessions.delete(id);
    }
    const known = this.sessions.get(requestedId);
    if (known) {
      if (known.versionId !== versionId) throw new DeskError('That review belongs to a different payment version.');
      return known;
    }
    const recorded = this.db.run(requestedId);
    if (recorded) {
      if (recorded.versionId !== versionId) throw new DeskError('That review belongs to a different payment version.');
      const session = new ReviewSession(requestedId, versionId);
      for (const event of recorded.progress ?? []) session.publish({ type: 'progress', value: event });
      for (const event of recorded.events) session.publish({ type: 'disclosure', value: event });
      session.publish({ type: 'result', value: recorded });
      this.sessions.set(requestedId, session);
      return session;
    }
    const running = this.active.get(versionId);
    if (running) {
      this.sessions.set(requestedId, running);
      return running;
    }
    const session = new ReviewSession(requestedId, versionId);
    this.sessions.set(requestedId, session);
    this.active.set(versionId, session);
    const complete = (event: VerifyEvent) => {
      this.active.delete(versionId);
      session.publish(event);
    };
    void Promise.resolve().then(() => this.runReview(versionId, (event) => session.publish(event), requestedId)).then(
      (result) => complete({ type: 'result', value: result }),
      (error: unknown) => complete({ type: 'error', value: error instanceof DeskError ? error.message : 'Treasury could not finish this review. Verify again.' }),
    );
    return session;
  }
}

let localSessions: ReviewSessions | undefined;
export const reviewSessions = () => localSessions ??= new ReviewSessions(store(), (versionId, emit, runId) => verify(versionId, emit, store(), {}, runId));
