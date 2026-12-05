import 'server-only';
import { allowedDestinations } from '../../../lib/fixtures';
import { reviewSessions, type ReviewSession } from '../../../lib/review-sessions';
import { act, desk, researchWebsite, store } from '../../../lib/service';
import { DeskError } from '../../../lib/store';
import type { Destination } from '../../../lib/types';

export const runtime = 'nodejs';

function text(value: unknown, max: number, optional = false) {
  if (typeof value !== 'string' || value.trim().length > max || (!optional && !value.trim())) throw new DeskError('Check the required payment fields.');
  return value.trim();
}

function streamReview(session: ReviewSession) {
  const encoder = new TextEncoder();
  let unsubscribe: (() => void) | undefined;
  const body = new ReadableStream({
    start(controller) {
      unsubscribe = session.subscribe((event) => {
        controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
        if (event.type === 'result' || event.type === 'error') controller.close();
      });
    },
    cancel() { unsubscribe?.(); },
  });
  return new Response(body, { headers: { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
}

export async function POST(request: Request) {
  const origin = request.headers.get('origin');
  const host = request.headers.get('host');
  if (origin && origin !== new URL(request.url).origin && origin !== `http://${host}`) {
    return Response.json({ error: 'Open the local PAYGATE desk to make changes.' }, { status: 403 });
  }
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) {
    return Response.json({ error: 'Send a JSON desk request.' }, { status: 415 });
  }
  try {
    const body = await request.json();
    if (!body || typeof body !== 'object') return Response.json({ error: 'Invalid desk request.' }, { status: 400 });
    if (body.operation === 'reset') {
      store().reset();
      return Response.json(desk());
    }
    if (body.operation === 'create' && Number.isSafeInteger(body.amountCents) && body.amountCents > 0
      && body.amountCents <= 100_000_000_000 && ['match', 'changed', 'unverified'].includes(body.scenario)
      && ['Purchase order', 'Receipt'].includes(body.kind)) {
      const version = store().createPayment({ supplierName: text(body.supplierName, 120), invoiceName: text(body.invoiceName, 120, true),
        amountCents: body.amountCents, scenario: body.scenario, kind: body.kind, reference: text(body.reference, 80), purpose: text(body.purpose, 1200) });
      return Response.json({ version, desk: desk() });
    }
    if (body.operation === 'document' && typeof body.versionId === 'string') {
      return Response.json(store().document(body.versionId), { headers: { 'Cache-Control': 'no-store' } });
    }
    if (body.operation === 'manual' && typeof body.versionId === 'string' && typeof body.approverId === 'string'
      && (body.state === 'approved' || body.state === 'declined')) {
      return Response.json(store().decide(body.versionId, body.approverId, body.state, text(body.reason, 1000), body.callbackConfirmed === true));
    }
    if (body.operation === 'website' && typeof body.runId === 'string') return Response.json(await researchWebsite(body.runId));
    if (body.operation === 'verify' && typeof body.versionId === 'string'
      && (body.runId === undefined || (typeof body.runId === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(body.runId)))) {
      return streamReview(reviewSessions().open(body.versionId, body.runId));
    }
    if (body.operation === 'act' && typeof body.runId === 'string') return Response.json(act(body.runId));
    if (body.operation === 'edit' && typeof body.versionId === 'string' && Number.isSafeInteger(body.amountCents)
      && body.amountCents > 0 && body.amountCents <= 100_000_000_000 && allowedDestinations.includes(body.destination as Destination)) {
      return Response.json(store().edit(body.versionId, body.amountCents, body.destination));
    }
    return Response.json({ error: 'Invalid desk request.' }, { status: 400 });
  } catch (error) {
    return Response.json({ error: error instanceof DeskError ? error.message : 'Treasury could not complete the request.' }, { status: error instanceof DeskError ? 409 : 500 });
  }
}
