/** Puts a real Deluge function under test: it runs in the lab's model of CRM, once for each message. */
import { parseDeluge } from '../zoho/lab/parse';
import { runDeluge } from '../zoho/lab/run';
import { DelugeError, Stopped, Unknown, text, toValue } from '../zoho/lab/value';
import { World, type Scenario } from '../zoho/lab/world';
import type { Automation, Effect } from './engine/handlers';
import { valueOf, type Delivery, type Mapping } from './engine/model';

/** Which CRM modules and fields the workflow uses. */
export interface Adapter {
  /** Where a message comes in, and the field for each thing in it. */
  messages: { module: string; id: string; receivedAt: string; fields: Record<string, string> };
  /** Where the records are made. */
  records: { module: string; from: string; key: string; fields: Record<string, string> };
  /** Whether CRM refuses a second record with the same key. */
  unique: boolean;
}

export const dispatchAdapter: Adapter = {
  messages: {
    module: 'Replay_Messages',
    id: 'Message_ID',
    receivedAt: 'Received_At',
    fields: { account: 'Account_Code', order: 'Order_Code', parcel: 'Parcel_No', service: 'Service_Level' },
  },
  records: {
    module: 'Replay_Dispatches',
    from: 'Source_Message',
    key: 'Dispatch_Key',
    fields: { account: 'Account_Code', order: 'Order_Code', parcel: 'Parcel_No', service: 'Service_Level' },
  },
  unique: true,
};

export class CannotReplay extends Error {}

const RUN = 'LOCAL';
const START = 770_000_000_001_000;

/** The function under test takes one argument: the CRM id of the message. */
export function delugeAutomation(
  script: string,
  revision: string,
  at: Adapter = dispatchAdapter,
): Automation {
  const program = parseDeluge(script);
  const param = program.main.params[0];
  if (!param || program.main.params.length > 1)
    throw new CannotReplay('The function must take one argument: the id of the message.');
  const store = `crm.${at.records.module}`;
  return {
    name: program.main.name,
    revision,
    run(deliveries: readonly Delivery[], m: Mapping) {
      const row = (d: Delivery, n: number) => ({
        id: String(START + n),
        Run_ID: RUN,
        [at.messages.id]: d.id,
        [at.messages.receivedAt]: d.receivedAt,
        ...Object.fromEntries(Object.entries(at.messages.fields).map(([f, api]) => [api, valueOf(d, f, m)])),
      });
      const scenario: Scenario = {
        records: { [`crm.${at.messages.module}`]: deliveries.map(row) },
        ...(at.unique ? { unique: { [store]: [at.records.key] } } : {}),
      };
      const world = new World(scenario);
      const held: { delivery: string; field: string }[] = [];
      deliveries.forEach((d, n) => {
        world.run = n + 1;
        const it = runDeluge(program, {
          given: { [param]: toValue(String(START + n)) },
          now: Date.parse(d.receivedAt),
          alerts: [],
          until: Date.now() + 2_000,
        });
        try {
          for (let r = it.next(); !r.done;) r = it.next(world.perform(r.value));
        } catch (e) {
          if (e instanceof Unknown || e instanceof Stopped)
            throw new CannotReplay(`The lab cannot run this function: ${e.message}`);
          if (!(e instanceof DelugeError)) throw e;
          // The function stopped by itself, and said why. That message waits for a person.
          held.push({ delivery: d.id, field: e.message });
        }
      });
      const effects = [...(world.rows.get(store)?.values() ?? [])].map(({ fields }): Effect => {
        const get = (api: string) => {
          const v = fields.get(api) ?? null;
          return v === null ? null : text(v);
        };
        return {
          from: get(at.records.from),
          key: get(at.records.key),
          fields: Object.fromEntries(Object.entries(at.records.fields).map(([f, api]) => [f, get(api)])),
        };
      });
      const wrote = new Set(effects.map((e) => e.from));
      const first = new Map(effects.map((e) => [e.key, e.from]));
      return {
        effects,
        skipped: [...(world.rows.get(`crm.${at.messages.module}`)?.values() ?? [])].flatMap(({ fields }) => {
          const id = text(fields.get(at.messages.id) ?? '');
          const key = text(fields.get(at.records.key) ?? '');
          const kept = first.get(key);
          return !wrote.has(id) && kept ? [{ delivery: id, keptFrom: kept, key }] : [];
        }),
        held,
      };
    },
  };
}
