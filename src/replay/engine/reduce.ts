/** The fewest messages that still go wrong in the same way. */
import type { Automation } from './handlers';
import { CHECKS, trial, type Failure } from './judge';
import type { Delivery, Incident } from './model';

export interface Reduction {
  deliveries: string[];
  /** `shortest`: every smaller set was tried. `irreducible`: no single message can go. `incomplete`: the budget ran out first. */
  proof: 'shortest' | 'irreducible' | 'incomplete';
  tried: number;
  /** A repeat is in it without the message it repeats, which stands for "the first one seen". */
  standsIn: string[];
  /** Each set tried, and whether it still went wrong the same way. */
  trace: { kept: string[]; same: boolean }[];
}
export interface ReduceOptions {
  /** Sets to try. */
  budget?: number;
  /** Also keep the right number of records, so the reduced case still fools a count. */
  countFooled?: boolean;
  /** Keep the message a repeat repeats. */
  causes?: boolean;
}

const same = (a: Failure, b: Failure) =>
  a.kind === b.kind &&
  ('request' in a && 'request' in b
    ? a.request === b.request
    : 'name' in a && 'name' in b && a.name === b.name);

function* choose<T>(list: readonly T[], n: number, from = 0): Generator<T[]> {
  if (n === 0) return yield [];
  for (let i = from; i <= list.length - n; i++)
    for (const rest of choose(list, n - 1, i + 1)) yield [list[i]!, ...rest];
}

const MOST_EVERY = 12;

/** Null when the messages do not go wrong that way to begin with. */
export function reduce(
  i: Incident,
  a: Automation,
  want: readonly Failure[],
  o: ReduceOptions = {},
): Reduction | null {
  const budget = o.budget ?? 5_000;
  const trace: Reduction['trace'] = [];
  const known = new Map<string, boolean>();
  const holds = (ds: readonly Delivery[]): boolean => {
    const id = JSON.stringify(ds.map((d) => d.id));
    const before = known.get(id);
    if (before !== undefined) return before;
    const ids = new Set(ds.map((d) => d.id));
    // What is expected is worked out again for these messages. Leaving a request out is not the same as losing it.
    let ok = !(o.causes && ds.some((d) => d.after !== undefined && !ids.has(d.after)));
    if (ok) {
      const { outcome } = trial(i, a, ds);
      ok =
        outcome.status === 'wrong' &&
        want.every((f) => outcome.failures.some((g) => same(f, g))) &&
        (!o.countFooled || CHECKS.count.passes(outcome));
    }
    known.set(id, ok);
    trace.push({ kept: ds.map((d) => d.id), same: ok });
    return ok;
  };
  const done = (ds: readonly Delivery[], proof: Reduction['proof']): Reduction => {
    const ids = new Set(ds.map((d) => d.id));
    return {
      deliveries: ds.map((d) => d.id),
      proof,
      tried: trace.length,
      standsIn: ds.filter((d) => d.after !== undefined && !ids.has(d.after)).map((d) => d.id),
      trace,
    };
  };
  const all = i.deliveries;
  if (!want.length || !holds(all)) return null;

  if (all.length <= MOST_EVERY) {
    for (let n = 1; n < all.length; n++)
      for (const ds of choose(all, n)) {
        if (trace.length >= budget) return done(all, 'incomplete');
        if (holds(ds)) return done(ds, 'shortest');
      }
    return done(all, 'shortest');
  }

  // Delta debugging: drop ever smaller blocks, and start again from whatever still fails.
  let now: Delivery[] = [...all];
  let parts = 2;
  while (now.length > 1) {
    const size = Math.ceil(now.length / parts);
    let smaller: Delivery[] | null = null;
    for (let k = 0; k < now.length && !smaller; k += size) {
      if (trace.length >= budget) return done(now, 'incomplete');
      const rest = [...now.slice(0, k), ...now.slice(k + size)];
      if (rest.length && holds(rest)) smaller = rest;
    }
    if (smaller) {
      now = smaller;
      parts = Math.max(2, parts - 1);
    } else if (size === 1) break;
    else parts = Math.min(now.length, parts * 2);
  }
  return done(now, 'irreducible');
}
