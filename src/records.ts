// The best runs on this device. They need no server, so they are there without internet too.
import { TOP } from './scores';

/** at: when it ended. 0 for a record from before this list, of which only the score is known. */
export interface Run { score: number; distance: number; at: number }

interface Memory { get(key: string): string | null; set(key: string, value: string): void }
const isCount = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;

export class Records {
  /** Best first. */
  runs: Run[] = [];
  /** The one that was just added, if it got in. */
  latest: Run | null = null;

  constructor(private memory: Memory) {
    try {
      const saved: unknown = JSON.parse(memory.get('runs') ?? '[]');
      if (Array.isArray(saved)) {
        for (const r of saved) if (isCount(r?.score) && isCount(r?.distance) && isCount(r?.at)) this.runs.push({ score: r.score, distance: r.distance, at: r.at });
      }
    } catch { /* starts again */ }
    const best = Number(memory.get('best'));
    if (!this.runs.length && isCount(best) && best > 0) this.runs.push({ score: best, distance: 0, at: 0 });
    this.runs.sort((a, b) => b.score - a.score).splice(TOP);
  }

  get isFull() { return this.runs.length === TOP; }

  /** Its place in the list, from 1, or null when it is not good enough. */
  add(score: number, distance: number): number | null {
    this.latest = null;
    if (score <= 0) return null;
    const above = this.runs.filter((run) => run.score >= score).length;
    if (above >= TOP) return null;
    this.latest = { score, distance, at: Date.now() };
    this.runs.splice(above, 0, this.latest);
    this.runs.splice(TOP);
    this.memory.set('runs', JSON.stringify(this.runs));
    return above + 1;
  }
}
