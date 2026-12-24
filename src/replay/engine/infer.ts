/** Works out which key an automation must be using, from nothing but the records it made. */
import { automationFor, type Effect } from './handlers';
import { keyOf, normal, type Delivery, type Mapping } from './model';

/** Every set of candidate fields, smallest first, that would have made exactly these records. An empty set stands for "every message". */
export function keysThatFit(
  deliveries: readonly Delivery[],
  effects: readonly Effect[],
  m: Mapping,
): string[][] {
  const names = [...new Set([...m.scope, ...m.identity, ...m.payload])];
  const shape = (l: readonly Effect[]) =>
    JSON.stringify(
      l.map((e) => keyOf([['from', e.from], ...names.map((f) => [f, normal(e.fields[f])] as const)])).sort(),
    );
  const seen = shape(effects);
  const fits = (key: string[]) => shape(automationFor(key, m).run(deliveries, m).effects) === seen;
  const fields = m.fields.filter((f) => f.use === 'candidate').map((f) => f.name);
  const sets = Array.from({ length: 2 ** fields.length - 1 }, (_, n) =>
    fields.filter((_f, k) => ((n + 1) >> k) & 1),
  ).sort((a, b) => a.length - b.length);
  return [[], ...sets].filter(fits);
}
