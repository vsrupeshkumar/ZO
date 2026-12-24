/** Automations under test. Each gets the messages in the order they are handled, and never what the owner expects. */
import { keyOf, labelOf, valueOf, type Delivery, type Mapping } from './model';

/** One record an automation made. */
export interface Effect {
  /** The message it was made from, if the automation says. */
  from: string | null;
  key: string | null;
  fields: Record<string, string | null>;
}
/** A message that made nothing, because an earlier one had its key. */
export interface Skipped {
  delivery: string;
  keptFrom: string;
  key: string;
}
/** A message without a value the key needs. It waits for a person. */
export interface Held {
  delivery: string;
  field: string;
}
export interface Ran {
  effects: Effect[];
  skipped: Skipped[];
  held: Held[];
}
export interface Automation {
  name: string;
  /** Changes when what it does changes. */
  revision: string;
  run(deliveries: readonly Delivery[], m: Mapping): Ran;
}

export const copyOf = (d: Delivery, m: Mapping): Record<string, string | null> =>
  Object.fromEntries(
    [...new Set([...m.scope, ...m.identity, ...m.payload])].map((f) => [f, valueOf(d, f, m)]),
  );

/** One request for each message that came in, whatever it says. */
export const eachMessage: Automation = {
  name: 'Every message',
  revision: 'each-message/1',
  run: (deliveries, m) => ({
    effects: deliveries.map((d) => ({ from: d.id, key: d.id, fields: copyOf(d, m) })),
    skipped: [],
    held: [],
  }),
};

/** The first message with a key wins. Later ones are left out, and never written over it. */
export function firstWins(key: readonly string[], m: Mapping): Automation {
  return {
    name: key.length ? key.map((f) => labelOf(m, f)).join(' and ') : 'Nothing',
    revision: `first-wins/1:${[...key].sort().join('+')}`,
    run(deliveries) {
      const seen = new Map<string, string>();
      const out: Ran = { effects: [], skipped: [], held: [] };
      for (const d of deliveries) {
        const pairs = [...m.scope, ...key].map((f) => [f, valueOf(d, f, m)] as const);
        const blank = pairs.find(([, v]) => v === null);
        if (blank) {
          out.held.push({ delivery: d.id, field: blank[0] });
          continue;
        }
        const k = keyOf(pairs);
        const first = seen.get(k);
        if (first !== undefined) out.skipped.push({ delivery: d.id, keptFrom: first, key: k });
        else {
          seen.set(k, d.id);
          out.effects.push({ from: d.id, key: k, fields: copyOf(d, m) });
        }
      }
      return out;
    },
  };
}

/** No fields at all means that every message counts. */
export const automationFor = (key: readonly string[], m: Mapping): Automation =>
  key.length ? firstWins(key, m) : eachMessage;
