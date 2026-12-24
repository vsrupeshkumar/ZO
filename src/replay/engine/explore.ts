/** The same messages in other orders, and changed in ways that must not matter. */
import type { Automation } from './handlers';
import { trial, type Outcome } from './judge';
import type { Delivery, Incident } from './model';

export interface OrderRun {
  order: string[];
  outcome: Outcome;
  /** False when a repeat is handled before the message it repeats. */
  causal: boolean;
  /** The first message after which the records are already wrong. */
  wrongAt: string | null;
}
export interface Orders {
  runs: OrderRun[];
  /** Whether that is every order there is, or a fixed sample. */
  every: boolean;
}

const MOST_EVERY = 6;
const SAMPLE = 500;

function* permutations<T>(list: readonly T[]): Generator<T[]> {
  if (list.length < 2) return yield [...list];
  for (let i = 0; i < list.length; i++)
    for (const rest of permutations([...list.slice(0, i), ...list.slice(i + 1)])) yield [list[i]!, ...rest];
}
/** Always the same sequence for a seed, so a run can be done again. */
export function dice(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}
function* shuffles<T>(list: readonly T[], n: number): Generator<T[]> {
  const roll = dice(1);
  yield [...list];
  for (let k = 1; k < n; k++) {
    const l = [...list];
    for (let i = l.length - 1; i > 0; i--) {
      const j = Math.floor(roll() * (i + 1));
      [l[i], l[j]] = [l[j]!, l[i]!];
    }
    yield l;
  }
}

export const isCausal = (order: readonly Delivery[]): boolean => {
  const at = new Map(order.map((d, i) => [d.id, i]));
  return order.every((d, i) => d.after === undefined || (at.get(d.after) ?? -1) < i);
};

/** Each order starts from nothing. When a message came in stays as it was. Only when it is handled moves. */
export function everyOrder(i: Incident, a: Automation): Orders {
  const every = i.deliveries.length <= MOST_EVERY;
  const runs: OrderRun[] = [];
  for (const order of every ? permutations(i.deliveries) : shuffles(i.deliveries, SAMPLE)) {
    const { outcome } = trial(i, a, order);
    let wrongAt: string | null = null;
    if (outcome.status === 'wrong')
      for (let n = 1; n <= order.length && !wrongAt; n++)
        if (trial(i, a, order.slice(0, n)).outcome.status === 'wrong') wrongAt = order[n - 1]!.id;
    runs.push({ order: order.map((d) => d.id), outcome, causal: isCausal(order), wrongAt });
  }
  return { runs, every };
}

export interface Variation {
  name: string;
  outcomes: Outcome[];
  holds: boolean;
}

/** Changes that a right automation does not mind. Each is judged by what the owner would then expect. */
export function variations(i: Incident, a: Automation): Variation[] {
  const { mapping: m, deliveries: ds, requests } = i;
  const last = ds.at(-1);
  if (!last) return [];
  const run = (name: string, ...changed: Pick<Incident, 'deliveries' | 'requests'>[]): Variation => {
    const outcomes = changed.map((c) => trial({ ...i, ...c }, a).outcome);
    return { name, outcomes, holds: outcomes.every((o) => o.status === 'right') };
  };
  const unused = (field: string) => {
    const used = new Set(ds.map((d) => d.fields[field]));
    let n = 1;
    while (used.has(`NEW-${n}`)) n++;
    return `NEW-${n}`;
  };
  const added = (d: Delivery, request: string | null) => ({
    deliveries: [...ds, d],
    requests: { ...requests, [d.id]: request },
  });
  const [first] = m.identity;
  const lastField = m.identity.at(-1);
  const idle = m.fields.find(
    (f) => !f.from && !m.identity.includes(f.name) && !m.scope.includes(f.name) && m.payload.includes(f.name),
  );
  const out = [
    run(
      'The last message is delivered once more',
      added({ ...last, id: `${last.id}-again` }, requests[last.id] ?? null),
    ),
    run('Every message has another transport id', {
      deliveries: ds.map((d) => ({ ...d, id: `T-${d.id}`, ...(d.after ? { after: `T-${d.after}` } : {}) })),
      requests: Object.fromEntries(Object.entries(requests).map(([k, v]) => [`T-${k}`, v])),
    }),
    run(
      'A message comes in a day earlier or later',
      ...ds.flatMap((d) =>
        [-1, 1].map((n) => ({
          deliveries: ds.map((x) =>
            x === d
              ? { ...x, receivedAt: new Date(Date.parse(x.receivedAt) + n * 86_400_000).toISOString() }
              : x,
          ),
          requests,
        })),
      ),
    ),
  ];
  if (lastField)
    out.push(
      run(
        `A new ${m.fields.find((f) => f.name === lastField)!.label.toLowerCase()} is asked for`,
        added(
          {
            ...last,
            id: 'N-1',
            after: undefined,
            fields: { ...last.fields, [lastField]: unused(lastField) },
          },
          'new-1',
        ),
      ),
    );
  if (first && first !== lastField)
    out.push(
      run(
        `Another ${m.fields.find((f) => f.name === first)!.label.toLowerCase()} uses the same numbers`,
        added(
          { ...last, id: 'N-2', after: undefined, fields: { ...last.fields, [first]: unused(first) } },
          'new-2',
        ),
      ),
    );
  if (idle)
    out.push(
      run(`The ${idle.label.toLowerCase()} is different on all of them`, {
        deliveries: ds.map((d) => ({ ...d, fields: { ...d.fields, [idle.name]: 'OTHER' } })),
        requests,
      }),
    );
  const scope = m.scope[0];
  if (scope) {
    const other = unused(scope);
    out.push(
      run(`Another ${m.fields.find((f) => f.name === scope)!.label.toLowerCase()} sends the same messages`, {
        deliveries: [
          ...ds,
          ...ds.map((d) => ({
            ...d,
            id: `B-${d.id}`,
            ...(d.after ? { after: `B-${d.after}` } : {}),
            fields: { ...d.fields, [scope]: other },
          })),
        ],
        requests: {
          ...requests,
          ...Object.fromEntries(Object.entries(requests).map(([k, v]) => [`B-${k}`, v && `B-${v}`])),
        },
      }),
    );
  }
  return out;
}
