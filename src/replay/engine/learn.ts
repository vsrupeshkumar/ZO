/**
 * Which fields make two messages the same request. The owner answers about
 * pairs. Everything the answers allow is kept, not only the simplest: three
 * messages can make one field look like enough, until a fourth comes.
 */
import { labelOf, valueOf, type Delivery, type Mapping } from './model';

export type Answer = 'same' | 'separate' | 'unsure';
export interface Label {
  a: string;
  b: string;
  answer: Answer;
}
export interface RuledOut {
  field: string;
  /** The pair that ruled it out. */
  a: string;
  b: string;
  missing: boolean;
}
export interface Question {
  a: Delivery;
  b: Delivery;
  /** Made up to tell the options apart. It did not happen. */
  synthetic: boolean;
  /** How many options say "same", and how many "separate". */
  same: number;
  separate: number;
  /** What the two differ in. */
  differ: string[];
}
export interface Learned {
  eligible: string[];
  ruledOut: RuledOut[];
  /** Every set of fields the answers allow, smallest first. */
  allowed: string[][];
  /** Those from which no field can go. */
  simplest: string[][];
  /** Answers that cannot all be true, as a chain of "same" that ends in a "separate". */
  contradictions: { chain: string[]; separate: [string, string] }[];
  /** Marked separate, with nothing in the messages that tells them apart. */
  tellApart: [string, string][];
  question: Question | null;
}

const subset = (a: readonly string[], b: readonly string[]) => a.every((x) => b.includes(x));

/** How "same" gets from one to the other, over as few pairs as possible. */
function chainOf(same: readonly Label[], from: string, to: string): string[] | null {
  const came = new Map<string, string | null>([[from, null]]);
  const queue = [from];
  for (let x; (x = queue.shift()) !== undefined;) {
    if (x === to) {
      const chain = [];
      for (let at: string | null = x; at !== null; at = came.get(at)!) chain.unshift(at);
      return chain;
    }
    for (const l of same) {
      const next = l.a === x ? l.b : l.b === x ? l.a : null;
      if (next !== null && !came.has(next)) {
        came.set(next, x);
        queue.push(next);
      }
    }
  }
  return null;
}

export function learn(deliveries: readonly Delivery[], m: Mapping, labels: readonly Label[]): Learned {
  const by = new Map(deliveries.map((d) => [d.id, d]));
  const known = labels.filter((l) => by.has(l.a) && by.has(l.b));
  const same = known.filter((l) => l.answer === 'same');
  const separate = known.filter((l) => l.answer === 'separate');
  const v = (id: string, f: string) => valueOf(by.get(id)!, f, m);

  const contradictions: Learned['contradictions'] = [];
  for (const l of separate) {
    const chain = chainOf(same, l.a, l.b);
    if (chain) contradictions.push({ chain, separate: [l.a, l.b] });
  }

  const eligible: string[] = [];
  const ruledOut: RuledOut[] = [];
  for (const f of m.fields.filter((x) => x.use === 'candidate').map((x) => x.name)) {
    const against = same.find((l) => v(l.a, f) !== v(l.b, f) || v(l.a, f) === null);
    if (against)
      ruledOut.push({
        field: f,
        a: against.a,
        b: against.b,
        missing: v(against.a, f) === null || v(against.b, f) === null,
      });
    else eligible.push(f);
  }

  // Two whose scope differs are apart already. A missing value tells nothing apart.
  const apart = (a: Delivery, b: Delivery, f: string) => {
    const x = valueOf(a, f, m);
    const y = valueOf(b, f, m);
    return x !== null && y !== null && x !== y;
  };
  const needs = separate
    .filter((l) => !m.scope.some((f) => apart(by.get(l.a)!, by.get(l.b)!, f)))
    .map((l) => ({ l, any: eligible.filter((f) => apart(by.get(l.a)!, by.get(l.b)!, f)) }));
  const tellApart = needs.filter((n) => !n.any.length).map((n): [string, string] => [n.l.a, n.l.b]);

  const allowed: string[][] = [];
  if (!contradictions.length && !tellApart.length)
    for (let bits = 1; bits < 1 << Math.min(eligible.length, 12); bits++) {
      const set = eligible.filter((_, k) => bits & (1 << k));
      if (needs.every((n) => n.any.some((f) => set.includes(f)))) allowed.push(set);
    }
  allowed.sort((x, y) => x.length - y.length);
  const simplest = allowed.filter((s) => !allowed.some((t) => t.length < s.length && subset(t, s)));
  return {
    eligible,
    ruledOut,
    allowed,
    simplest,
    contradictions,
    tellApart,
    question: ask(deliveries, m, known, allowed, apart),
  };
}

/** The pair whose answer settles the most: the closer to half and half the options are, the better. */
function ask(
  deliveries: readonly Delivery[],
  m: Mapping,
  known: readonly Label[],
  allowed: readonly string[][],
  apart: (a: Delivery, b: Delivery, f: string) => boolean,
): Question | null {
  if (allowed.length < 2) return null;
  const asked = new Set(known.flatMap((l) => [`${l.a} ${l.b}`, `${l.b} ${l.a}`]));
  const judged = (a: Delivery, b: Delivery, synthetic: boolean): Question => {
    const differ = m.fields.filter((f) => f.use === 'candidate' && apart(a, b, f.name)).map((f) => f.name);
    const separate = allowed.filter((s) => s.some((f) => differ.includes(f))).length;
    return { a, b, synthetic, separate, same: allowed.length - separate, differ };
  };
  const best = (l: Question[]) =>
    l
      .filter((q) => q.same && q.separate)
      .sort(
        (x, y) =>
          Math.min(y.same, y.separate) - Math.min(x.same, x.separate) || x.differ.length - y.differ.length,
      )[0];
  const real: Question[] = [];
  deliveries.forEach((a, i) => {
    for (const b of deliveries.slice(i + 1))
      if (!asked.has(`${a.id} ${b.id}`) && !m.scope.some((f) => apart(a, b, f)))
        real.push(judged(a, b, false));
  });
  const found = best(real);
  if (found) return found;
  // Nothing that happened tells the options apart. Change one field of a real message, and say that it is made up.
  const base = deliveries.find((d) => m.identity.every((f) => valueOf(d, f, m) !== null));
  if (!base) return null;
  const made = m.fields
    .filter((f) => f.use === 'candidate')
    .map((f) => {
      const id = `EX-${f.name}`;
      const d: Delivery = f.from
        ? {
            ...base,
            id,
            after: undefined,
            receivedAt: new Date(Date.parse(base.receivedAt) + 86_400_000).toISOString(),
          }
        : {
            ...base,
            id,
            after: undefined,
            fields: { ...base.fields, [f.name]: `${base.fields[f.name] ?? ''}-B` },
          };
      return judged(base, d, true);
    })
    .filter((q) => !asked.has(`${q.a.id} ${q.b.id}`));
  return best(made) ?? null;
}

/** "Order and parcel", for a set of fields. */
export const inWords = (set: readonly string[], m: Mapping): string => {
  const l = set.map((f, i) => (i ? labelOf(m, f).toLowerCase() : labelOf(m, f)));
  return l.length < 2 ? (l[0] ?? 'nothing') : `${l.slice(0, -1).join(', ')} and ${l.at(-1)}`;
};
