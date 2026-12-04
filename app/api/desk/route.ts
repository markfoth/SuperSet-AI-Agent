import 'server-only';
import { allowedDestinations } from '../../../lib/fixtures';
import { act, desk, store, verify } from '../../../lib/service';
import { DeskError } from '../../../lib/store';
import type { Destination, VerifyEvent } from '../../../lib/types';

export const runtime = 'nodejs';

function streamReview(id: string) {
  const encoder = new TextEncoder();
  let cancelled = false;
  const body = new ReadableStream({
    async start(controller) {
      const emit = (event: VerifyEvent) => {
        if (!cancelled) controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
      };
      try {
        emit({ type: 'result', value: await verify(id, emit) });
      } catch (error) {
        emit({ type: 'error', value: error instanceof DeskError ? error.message : 'Treasury could not finish this review. Verify again.' });
      } finally {
        if (!cancelled) controller.close();
      }
    },
    cancel() { cancelled = true; },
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
    if (body.operation === 'verify' && typeof body.versionId === 'string') return streamReview(body.versionId);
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
