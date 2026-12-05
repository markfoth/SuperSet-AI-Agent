import 'server-only';
import { scoreboard } from '../../../lib/engine';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Every real-company test invoice run both ways (PayGate and an ordinary agent), from saved answers. Worked out once.
let board: ReturnType<typeof scoreboard> | undefined;

export async function GET() {
  try {
    return Response.json(await (board ??= scoreboard()));
  } catch {
    board = undefined;
    return Response.json({ error: 'The scoreboard could not be worked out.' }, { status: 500 });
  }
}
