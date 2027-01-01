type Task = { at: number; phase: number; seq: number; run: () => void };
const compare = (left: Task, right: Task) => left.at - right.at || left.phase - right.phase || left.seq - right.seq;

/** Sort the large immutable tape once. Only live deadlines enter the small priority queue. */
export function timeline() {
  let sequence = 0;
  const source: Task[] = [], deadlines: Task[] = [];
  function stage(at: number, phase: number, run: () => void) {
    if (!Number.isFinite(at)) throw Error('Invalid event time');
    source.push({ at, phase, seq: sequence++, run });
  }
  function later(at: number, phase: number, run: () => void) {
    if (!Number.isFinite(at)) throw Error('Invalid deadline');
    const task = { at, phase, seq: sequence++, run };
    let lo = 0, hi = deadlines.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (compare(deadlines[mid], task) > 0) lo = mid + 1;
      else hi = mid;
    }
    deadlines.splice(lo, 0, task);
  }
  function run(until: number) {
    source.sort(compare);
    let i = 0;
    while (i < source.length || deadlines.length) {
      const input = source[i], due = deadlines.at(-1);
      const useInput = input && (!due || compare(input, due) <= 0);
      const next = useInput ? input : due!;
      if (next.at > until) break;
      if (useInput) i++; else deadlines.pop();
      next.run();
    }
  }
  return { stage, later, run };
}
