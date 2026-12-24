/** Holds what an automation made against what the owner says was asked for. Counting is not enough: 3 of 3 can be wrong. */
import type { Effect, Ran, Automation } from './handlers';
import {
  identityOf,
  keyOf,
  nameOf,
  normal,
  valueOf,
  type Delivery,
  type Incident,
  type Mapping,
} from './model';

/** One record there should be. Exactly one. */
export interface Expected {
  request: string;
  name: string;
  fields: Record<string, string | null>;
  payload: Record<string, string | null>;
  from: string[];
}
export interface Doubt {
  kind: 'undecided' | 'same name' | 'different names';
  text: string;
  deliveries: string[];
}
export interface Expectations {
  list: Expected[];
  /** Why the owner's word is not enough to judge by. */
  doubts: Doubt[];
}

const fieldsOf = (d: Delivery, m: Mapping, fields: readonly string[]) =>
  Object.fromEntries(fields.map((f) => [f, valueOf(d, f, m)]));
/** By the clock, and by place in the list when two came in at once. */
export const byArrival = (deliveries: readonly Delivery[]): Delivery[] =>
  [...deliveries].sort((a, b) => Date.parse(a.receivedAt) - Date.parse(b.receivedAt));

/** Worked out again for whatever messages are left, so that a smaller case is judged by its own standard. */
export function expectations(
  i: Pick<Incident, 'requests' | 'mapping'>,
  deliveries: readonly Delivery[],
): Expectations {
  const m = i.mapping;
  const groups = new Map<string, Delivery[]>();
  const doubts: Doubt[] = [];
  for (const d of byArrival(deliveries)) {
    const r = i.requests[d.id] ?? null;
    if (r === null)
      doubts.push({
        kind: 'undecided',
        text: `Nobody has said which request ${d.id} is for.`,
        deliveries: [d.id],
      });
    else groups.set(r, [...(groups.get(r) ?? []), d]);
  }
  const names = new Map<string, Delivery>();
  const list: Expected[] = [];
  for (const [request, ds] of groups) {
    const first = ds[0]!;
    const odd = ds.find((d) => identityOf(d, m) !== identityOf(first, m));
    if (odd)
      doubts.push({
        kind: 'different names',
        text: `${first.id} and ${odd.id} are marked as the same ${m.noun}, but they name different ones.`,
        deliveries: [first.id, odd.id],
      });
    const other = names.get(identityOf(first, m));
    if (other)
      doubts.push({
        kind: 'same name',
        text: `${other.id} and ${first.id} are marked as separate ${m.nouns}, but nothing in them says which is which. Ask the sender for an identifier that does.`,
        deliveries: [other.id, first.id],
      });
    else names.set(identityOf(first, m), first);
    const fields = fieldsOf(first, m, [...m.scope, ...m.identity]);
    list.push({
      request,
      name: nameOf(fields, m),
      fields,
      payload: fieldsOf(first, m, m.payload),
      from: ds.map((d) => d.id),
    });
  }
  return { list, doubts };
}

export type Failure =
  { kind: 'repeated' | 'missing' | 'changed'; request: string } | { kind: 'unexpected'; name: string };
export interface Row {
  request: string;
  name: string;
  fields: Record<string, string | null>;
  from: string[];
  made: Effect[];
  /** Payload fields that did not arrive as sent. */
  changed: string[];
}
export interface Outcome {
  /** `unverified` when the owner has not said enough. It is never counted as right. */
  status: 'right' | 'wrong' | 'unverified';
  expected: number;
  made: number;
  rows: Row[];
  unexpected: Effect[];
  failures: Failure[];
  doubts: Doubt[];
}

export function judge(e: Expectations, effects: readonly Effect[], m: Mapping): Outcome {
  const named = (fields: Record<string, string | null>) =>
    keyOf([...m.scope, ...m.identity].map((f) => [f, normal(fields[f])]));
  const rows = new Map<string, Row>();
  const wanted = new Map<Row, Expected>();
  for (const x of e.list) {
    const row: Row = {
      request: x.request,
      name: x.name,
      fields: x.fields,
      from: x.from,
      made: [],
      changed: [],
    };
    wanted.set(row, x);
    if (!rows.has(named(x.fields))) rows.set(named(x.fields), row);
  }
  const unexpected: Effect[] = [];
  for (const made of effects) {
    const row = rows.get(named(made.fields));
    if (row) row.made.push(made);
    else unexpected.push(made);
  }
  const failures: Failure[] = [];
  for (const [row, x] of wanted) {
    row.changed = m.payload.filter((f) => row.made.some((made) => normal(made.fields[f]) !== x.payload[f]));
    if (row.made.length === 0) failures.push({ kind: 'missing', request: row.request });
    if (row.made.length > 1) failures.push({ kind: 'repeated', request: row.request });
    if (row.changed.length) failures.push({ kind: 'changed', request: row.request });
  }
  for (const u of unexpected) failures.push({ kind: 'unexpected', name: nameOf(u.fields, m) });
  return {
    status: e.doubts.length ? 'unverified' : failures.length ? 'wrong' : 'right',
    expected: e.list.length,
    made: effects.length,
    rows: [...wanted.keys()],
    unexpected,
    failures,
    doubts: e.doubts,
  };
}

export interface Trial {
  ran: Ran;
  outcome: Outcome;
}
export function trial(i: Incident, a: Automation, deliveries: readonly Delivery[] = i.deliveries): Trial {
  const ran = a.run(deliveries, i.mapping);
  return { ran, outcome: judge(expectations(i, deliveries), ran.effects, i.mapping) };
}

/** Four ways to check a run. The first two are what most people have. */
export const CHECKS = {
  status: { name: 'Every run succeeded', passes: () => true },
  count: { name: 'The number of records', passes: (o: Outcome) => o.expected === o.made },
  identity: {
    name: 'Which records, and how many of each',
    passes: (o: Outcome) => o.status !== 'unverified' && !o.failures.some((f) => f.kind !== 'changed'),
  },
  payload: {
    name: 'Which records, how many, and what they say',
    passes: (o: Outcome) => o.status === 'right',
  },
} satisfies Record<string, { name: string; passes: (o: Outcome) => boolean }>;

/** "3 expected. 3 created. 1 repeated. 1 missing." */
export function sumUp(o: Outcome): string {
  // Without the owner's word there is no number to expect, and nothing to call a repeat.
  if (o.status === 'unverified') return `${o.made} created. Not verified.`;
  const n = (k: Failure['kind']) => o.failures.filter((f) => f.kind === k).length;
  return [
    `${o.expected} expected.`,
    `${o.made} created.`,
    n('repeated') && `${n('repeated')} repeated.`,
    n('missing') && `${n('missing')} missing.`,
    n('unexpected') && `${n('unexpected')} unexpected.`,
    n('changed') && `${n('changed')} changed.`,
    o.status === 'right' && 'All right.',
  ]
    .filter(Boolean)
    .join(' ');
}
