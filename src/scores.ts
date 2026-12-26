// Client for the shared top 5. Every function resolves: when the network or the
// server fails the game carries on as if there were no table.

export interface Row { name: string; score: number; distance: number }
export type SaveResult =
  | { ok: true; rank: number | null; rows: Row[] }
  | { ok: false; reason: 'name' | 'expired' | 'retry' };

export const TOP = 5;
/** In the order of a Spanish keyboard: ten, ten and seven. */
export const LETTERS = 'QWERTYUIOPASDFGHJKLÑZXCVBNM';
export const isName = (v: unknown): v is string => typeof v === 'string' && /^[A-ZÑ]{4}$/.test(v);
const isCount = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
export const isUuid = (v: unknown): v is string =>
  typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v);
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/** Nothing from the server is used until it has exactly the expected shape. */
function readRows(body: unknown): Row[] | null {
  if (!isObject(body) || !Array.isArray(body.scores)) return null;
  const rows: Row[] = [];
  for (const r of body.scores.slice(0, TOP)) {
    if (!isObject(r) || !isName(r.name) || !isCount(r.score) || !isCount(r.distance)) return null;
    rows.push({ name: r.name, score: r.score, distance: r.distance });
  }
  return rows.sort((a, b) => b.score - a.score);
}

async function call(path: string, timeout: number, init: RequestInit = {}): Promise<{ status: number; body: unknown } | null> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), timeout);
  try {
    const response = await fetch(path, { ...init, signal: abort.signal, credentials: 'omit', cache: 'no-store' });
    const text = await response.text();
    let body: unknown = null;
    try { body = JSON.parse(text); } catch { /* handled as a bad shape */ }
    return { status: response.status, body };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function loadTop(): Promise<Row[] | null> {
  const r = await call('/api/scores', 6000);
  return r?.status === 200 ? readRows(r.body) : null;
}

/** Tells the server a run is starting. Resolves to its id, or null. */
export async function openRun(): Promise<string | null> {
  const r = await call('/api/runs', 8000, { method: 'POST' });
  return r?.status === 201 && isObject(r.body) && isUuid(r.body.run) ? r.body.run : null;
}

/** The server keeps one row per player and per name. It answers 200, without a rank, when this run improves neither. */
export async function saveScore(run: string, player: string, row: Row): Promise<SaveResult> {
  const r = await call('/api/scores', 9000, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ run, player, ...row }),
  });
  if (r?.status === 201 || r?.status === 200) {
    const rows = readRows(r.body);
    const rank = isObject(r.body) && isCount(r.body.rank) && r.body.rank > 0 ? r.body.rank : null;
    return rows ? { ok: true, rank, rows } : { ok: false, reason: 'expired' };
  }
  const code = r && isObject(r.body) ? r.body.error : null;
  if (code === 'invalid_name') return { ok: false, reason: 'name' };
  if (r && r.status >= 400 && r.status < 500 && r.status !== 429 && r.status !== 408) return { ok: false, reason: 'expired' };
  return { ok: false, reason: 'retry' };
}
