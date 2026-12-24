/**
 * A small Zoho to break things in: records, invoices, messages and web calls,
 * all in memory. It answers in the shapes Zoho documents, and nothing leaves it.
 */
import type { Call } from './run';
import { DMap, DelugeError, Unknown, copy, json, number, text, toValue, type Value } from './value';

export interface Scenario {
  /** What this rehearses, in a few words. */
  about?: string | undefined;
  /** The function's arguments and the variables Zoho hands it, such as `input` or `message`. */
  given?: Record<string, unknown> | undefined;
  /** Records there from the start: { "crm.Deals": [{ "id": "…", … }] }. */
  records?: Record<string, Record<string, unknown>[]> | undefined;
  /** CRM organisation variables. */
  variables?: Record<string, string> | undefined;
  /** What web addresses answer, and whether the same request may be sent twice. Unsaid means the lab does not know. */
  web?:
    | {
        url: string;
        method?: string | undefined;
        reply?: unknown;
        repeats?: 'safe' | 'harmful' | undefined;
      }[]
    | undefined;
  /** Fields set to "do not allow duplicate values": { "crm.Tasks": ["Once_Key"] }. */
  unique?: Record<string, string[]> | undefined;
}

export interface Made {
  /** The line of the script that did it. */
  line: number;
  what: string;
  kind: 'money' | 'record' | 'web' | 'message';
}
interface Row {
  fields: Map<string, Value>;
  made: Made | null;
  /** Who wrote each changed field last. */
  wrote: Map<string, Made>;
  run: number;
}

const MONEY = new Set([
  'books',
  'invoice',
  'billing',
  'inventory',
  'subscriptions',
  'expense',
  'payroll',
  'checkout',
]);
type Verb =
  | 'create'
  | 'read'
  | 'list'
  | 'search'
  | 'update'
  | 'delete'
  | 'upsert'
  | 'createMany'
  | 'updateMany'
  | 'variable'
  | 'related'
  | 'tell';
/** Which argument holds what, for each task, from Zoho's own pages. */
interface Shape {
  verb: Verb;
  module?: number;
  id?: number;
  data?: number;
}
const crm: Record<string, Shape> = {
  createRecord: { verb: 'create', module: 0, data: 1 },
  getRecordById: { verb: 'read', module: 0, id: 1 },
  getRecords: { verb: 'list', module: 0 },
  searchRecords: { verb: 'search', module: 0, data: 1 },
  updateRecord: { verb: 'update', module: 0, id: 1, data: 2 },
  deleteRecord: { verb: 'delete', module: 0, id: 1 },
  upsert: { verb: 'upsert', module: 0, data: 1 },
  bulkCreate: { verb: 'createMany', module: 0, data: 1 },
  bulkUpdate: { verb: 'updateMany', module: 0, data: 1 },
  getRelatedRecords: { verb: 'related', module: 0, id: 2 },
  getOrgVariable: { verb: 'variable' },
};
const finance: Record<string, Shape> = {
  createRecord: { verb: 'create', module: 0, data: 2 },
  getRecords: { verb: 'list', module: 0, data: 2 },
  getRecordsByID: { verb: 'read', module: 0, id: 2 },
  getRecordById: { verb: 'read', module: 0, id: 2 },
  updateRecord: { verb: 'update', module: 0, id: 2, data: 3 },
};
const creator: Record<string, Shape> = {
  createRecord: { verb: 'create', module: 2, data: 3 },
  getRecordById: { verb: 'read', module: 2, id: 3 },
  getRecords: { verb: 'list', module: 2 },
  updateRecord: { verb: 'update', module: 2, id: 3, data: 4 },
};
const says: Shape = { verb: 'tell' };
const SERVICES: Record<string, Record<string, Shape>> = {
  crm,
  books: finance,
  invoice: finance,
  billing: finance,
  inventory: finance,
  subscriptions: finance,
  creator,
  desk: {
    create: { verb: 'create', module: 1, data: 2 },
    getRecordById: { verb: 'read', module: 1, id: 2 },
    getRecords: { verb: 'list', module: 1 },
    update: { verb: 'update', module: 1, id: 2, data: 3 },
  },
  projects: { create: { verb: 'create', module: 2, data: 3 } },
  people: { create: { verb: 'create', module: 0, data: 1 } },
  cliq: { postToChannel: says, postToUser: says, postToBot: says, postToChat: says, postToThread: says },
};

/** Made ids sit in a range of their own, so two runs can be compared without them. */
const IDS = 770_001_000_000_000;
const NEW_ID = /77000[1-9]\d{9}/g;

const lookup = (c: Call): { service: string; shape: Shape } => {
  const [, service = '', task = ''] = c.task.split('.');
  const s = Object.hasOwn(SERVICES, service) ? SERVICES[service]! : {};
  if (!Object.hasOwn(s, task)) throw new Unknown(c.task);
  return { service, shape: s[task]! };
};
const singular = (m: string) => m.toLowerCase().replace(/ies$/, 'y').replace(/s$/, '');
const asMap = (v: Value | undefined): DMap => {
  if (v instanceof DMap) return v;
  if (typeof v === 'string') {
    const m = toValue(JSON.parse(v || '{}'));
    if (m instanceof DMap) return m;
  }
  throw new DelugeError('This call needs a map of fields');
};
const article = (s: string) => `${/^[aeiou]/i.test(s) ? 'an' : 'a'} ${s}`;
const APP: Record<string, string> = { crm: 'CRM', desk: 'Desk', cliq: 'Cliq' };
const app = (s: string) => APP[s] ?? s[0]!.toUpperCase() + s.slice(1);

/** What a call does, for a person. */
export function describe(c: Call): string {
  if (c.task === 'insert') return `add ${article(text(c.args[0]!))} record in Creator`;
  if (c.task === 'sendmail') return `send an e-mail to ${text(c.with.get('to') ?? '').slice(0, 80)}`;
  if (c.task === 'sendsms') return 'send a text message';
  if (c.task.startsWith('invoke')) {
    const where = text(c.with.get('url') ?? c.with.get('path') ?? '').split('?')[0]!;
    return `${text(c.with.get('type') ?? 'GET').toUpperCase()} ${where.slice(0, 80)}`;
  }
  const { service, shape } = lookup(c);
  const module = shape.module === undefined ? '' : text(c.args[shape.module] ?? '').slice(0, 40);
  const one = `${article(`${app(service)} ${singular(module)}`)}`;
  const words: Record<Verb, string> = {
    create: `create ${one}`,
    upsert: `create or update ${one}`,
    createMany: `create ${app(service)} ${module}`,
    update: `update ${one}`,
    updateMany: `update ${app(service)} ${module}`,
    delete: `delete ${one}`,
    read: `read ${one}`,
    list: `list ${app(service)} ${module}`,
    search: `search ${app(service)} ${module}`,
    related: `read related ${module}`,
    variable: `read the variable ${text(c.args[0] ?? '')}`,
    tell: `post to ${text(c.args[0] ?? '').slice(0, 80)} in Cliq`,
  };
  return words[shape.verb];
}

const headerOf = (c: Call, name: string): string | null => {
  const h = c.with.get('headers');
  if (h instanceof DMap) for (const [k, v] of h.m) if (k.toLowerCase() === name) return text(v);
  return null;
};

export class World {
  readonly rows = new Map<string, Map<string, Row>>();
  readonly sent: { made: Made; body: string }[] = [];
  /** Which run is calling. A search that lags does not show what an earlier run made. */
  run = 1;
  lagging = false;
  private readonly answered = new Map<string, Value>();
  private readonly counts = new Map<string, number>();

  constructor(private readonly s: Scenario) {
    for (const [store, list] of Object.entries(s.records ?? {}))
      for (const r of list) {
        const fields = (toValue(r) as DMap).m;
        this.store(store).set(text(fields.get('id') ?? ''), { fields, made: null, wrote: new Map(), run: 0 });
      }
  }

  private store(name: string) {
    let s = this.rows.get(name);
    if (!s) this.rows.set(name, (s = new Map()));
    return s;
  }

  /** Whether this call changes something, and what kind of thing. Null if it only reads. */
  changes(c: Call): Made['kind'] | null {
    if (c.task === 'insert') return 'record';
    if (c.task === 'sendmail' || c.task === 'sendsms') return 'message';
    if (c.task.startsWith('invoke')) {
      const rule = this.rule(c);
      return /^(get|head|options)$/i.test(this.verb(c)) || rule?.repeats === 'safe'
        ? null
        : rule?.repeats === 'harmful'
          ? 'record'
          : 'web';
    }
    const { service, shape } = lookup(c);
    if (shape.verb === 'tell') return 'message';
    if (['read', 'list', 'search', 'related', 'variable'].includes(shape.verb)) return null;
    return MONEY.has(service) ? 'money' : 'record';
  }

  /** What Zoho answers when it says no. */
  refusal(c: Call): Value {
    const [, service = ''] = c.task.split('.');
    if (MONEY.has(service)) return toValue({ code: 1002, message: 'Refused by the rehearsal' });
    return toValue({
      code: 'INTERNAL_ERROR',
      details: {},
      message: 'Refused by the rehearsal',
      status: 'error',
    });
  }

  private verb = (c: Call) => text(c.with.get('type') ?? 'GET');
  private rule(c: Call) {
    const url = text(c.with.get('url') ?? c.with.get('path') ?? '');
    const verb = this.verb(c).toUpperCase();
    return this.s.web?.find((w) => url.includes(w.url) && (!w.method || w.method.toUpperCase() === verb));
  }

  perform(c: Call): Value {
    const kind = this.changes(c);
    const made: Made = { line: c.line, what: describe(c), kind: kind ?? 'record' };
    if (c.task === 'insert') return this.create(`creator.${text(c.args[0]!)}`, asMap(c.args[1]), made).id;
    if (c.task === 'sendmail' || c.task === 'sendsms') {
      this.sent.push({ made, body: json(new DMap(c.with)) });
      return null;
    }
    if (c.task.startsWith('invoke')) return this.web(c, kind && made);

    const { service, shape } = lookup(c);
    const arg = (i: number | undefined) => (i === undefined ? null : (c.args[i] ?? null));
    const module = text(arg(shape.module) ?? '');
    const name = `${service}.${module}`;
    const money = MONEY.has(service);
    const found = (r: Row | undefined, id: Value) => {
      if (!r)
        return toValue({
          code: money ? 1002 : 'INVALID_DATA',
          message: 'the id given seems to be invalid',
          status: 'error',
        });
      const all = copy(new DMap(r.fields));
      all.m.set('id', text(id!));
      if (!money) return all;
      all.m.set(`${singular(module)}_id`, text(id!));
      return new DMap(
        new Map<string, Value>([
          ['code', 0],
          ['message', 'success'],
          [singular(module), all],
        ]),
      );
    };
    const answer = (a: { id: string; taken?: string }): Value => {
      if (a.taken)
        return toValue({
          code: 'DUPLICATE_DATA',
          details: { api_name: a.taken },
          message: 'duplicate data',
          status: 'error',
        });
      if (money) return found(this.store(name).get(a.id), a.id);
      if (service === 'creator') return toValue({ code: 3000, data: { ID: a.id }, message: 'success' });
      return toValue({ id: a.id, Created_Time: '2027-01-15T09:00:00+00:00' });
    };
    const list = (rows: [string, Row][]): Value => {
      const all = rows.map(([id, r]) => {
        const one = found(r, id) as DMap;
        return money ? one.m.get(singular(module))! : one;
      });
      return money
        ? new DMap(
            new Map<string, Value>([
              ['code', 0],
              ['message', 'success'],
              [module.toLowerCase(), all],
            ]),
          )
        : all;
    };
    const rows = [...this.store(name)];

    switch (shape.verb) {
      case 'variable': {
        const key = text(c.args[0] ?? '');
        return Object.hasOwn(this.s.variables ?? {}, key) ? this.s.variables![key]! : null;
      }
      case 'tell':
        this.sent.push({ made, body: json(c.args) });
        return toValue({ status: 'success' });
      case 'read': {
        const id = text(arg(shape.id));
        return found(this.store(name).get(id), id);
      }
      case 'create':
        return answer(this.create(name, asMap(arg(shape.data)), made));
      case 'createMany': {
        const l = arg(shape.data);
        if (!Array.isArray(l)) throw new DelugeError('This call needs a list of records');
        return l.map((r) => answer(this.create(name, asMap(r), made)));
      }
      case 'update':
        return this.update(name, text(arg(shape.id)), asMap(arg(shape.data)), made)
          ? toValue(money ? { code: 0, message: 'success' } : { id: text(arg(shape.id)) })
          : found(undefined, null);
      case 'updateMany': {
        const l = arg(shape.data);
        if (!Array.isArray(l)) throw new DelugeError('This call needs a list of records');
        return l.map((r) => {
          const id = text(asMap(r).m.get('id') ?? '');
          return this.update(name, id, asMap(r), made) ? toValue({ id }) : found(undefined, null);
        });
      }
      case 'upsert': {
        const data = asMap(arg(shape.data));
        const id = text(data.m.get('id') ?? '');
        if (this.update(name, id, data, made)) return toValue({ id });
        const a = this.create(name, data, made);
        if (a.taken) this.update(name, a.id, data, made);
        return toValue({ id: a.id });
      }
      case 'delete':
        this.store(name).delete(text(arg(shape.id)));
        return toValue({ status: 'success' });
      case 'related': {
        const parent = text(arg(shape.id));
        return list(
          rows.filter(([, r]) =>
            ['What_Id', 'Parent_Id', 'Who_Id', 'Deal_Name'].some(
              (k) => text(r.fields.get(k) ?? '') === parent,
            ),
          ),
        );
      }
      case 'list': {
        const by = arg(shape.data);
        if (by === null || by === '') return list(rows);
        const want =
          by instanceof DMap
            ? [...by.m].map(([k, v]) => [k, text(v)] as const)
            : text(by)
                .split('&')
                .map((x) => [x.split('=')[0]!, decodeURIComponent(x.split('=').slice(1).join('='))] as const);
        const paging = new Set(['page', 'per_page', 'sort_column', 'sort_order']);
        return list(
          rows.filter(([, r]) =>
            want.every(
              ([k, v]) => paging.has(k) || text(r.fields.get(k) ?? '').toLowerCase() === v.toLowerCase(),
            ),
          ),
        );
      }
      case 'search':
        return list(
          rows
            .filter(([, r]) => !(this.lagging && r.run > 0 && r.run < this.run))
            .filter(([id, r]) => fits(text(arg(shape.data)), id, r.fields)),
        );
    }
  }

  private create(store: string, data: DMap, made: Made): { id: string; taken?: string } {
    const s = this.store(store);
    for (const f of this.s.unique?.[store] ?? []) {
      const v = data.m.get(f) ?? null;
      if (v !== null && v !== '')
        for (const [id, r] of s) if (text(r.fields.get(f) ?? null) === text(v)) return { id, taken: f };
    }
    const n = (this.counts.get(store) ?? 0) + 1;
    this.counts.set(store, n);
    const id = String(IDS + (storeNumber(store) % 900_000) * 1_000 + n);
    s.set(id, { fields: copy(data).m, made, wrote: new Map(), run: this.run });
    return { id };
  }

  private update(store: string, id: string, data: DMap, made: Made): boolean {
    const r = this.store(store).get(id);
    if (!r) return false;
    for (const [k, v] of copy(data).m) {
      if (k === 'id') continue;
      r.fields.set(k, v);
      r.wrote.set(k, made);
    }
    return true;
  }

  private web(c: Call, made: Made | null): Value {
    const rule = this.rule(c);
    const reply = toValue(rule?.reply ?? {});
    if (!made) return reply;
    const key = headerOf(c, 'idempotency-key');
    if (key && this.answered.has(key)) return copy(this.answered.get(key)!);
    this.sent.push({
      made,
      body: `${json(c.with.get('parameters') ?? null)}${json(c.with.get('body') ?? null)}`,
    });
    if (key) this.answered.set(key, reply);
    return copy(reply);
  }
}

/** The same store always gets the same range of ids, whatever ran before. */
const storeNumber = (s: string) => [...s].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 900_007, 7);
/** Texts from two runs, without the ids each made up. */
export const withoutIds = (s: string) => s.replace(NEW_ID, 'NEW');

/** "((Email:equals:a@b.c)and(Stage:equals:Won))". */
function fits(criteria: string, id: string, fields: Map<string, Value>): boolean {
  let p = 0;
  const one = (): boolean => {
    if (criteria[p] === '(') p++;
    let ok: boolean;
    if (criteria[p] === '(') {
      ok = one();
      for (let m; (m = /^\s*(and|or)\s*/i.exec(criteria.slice(p)));) {
        p += m[0].length;
        const next = one();
        ok = m[1]!.toLowerCase() === 'and' ? ok && next : ok || next;
      }
    } else {
      const end = criteria.indexOf(')', p);
      const [field = '', op = '', ...rest] = criteria.slice(p, end < 0 ? undefined : end).split(':');
      p = end < 0 ? criteria.length : end;
      const want = rest.join(':').toLowerCase();
      const v = field === 'id' ? id : (fields.get(field) ?? null);
      const has = v === null ? '' : text(v).toLowerCase();
      const tests: Record<string, () => boolean> = {
        equals: () => has === want,
        not_equal: () => has !== want,
        starts_with: () => has.startsWith(want),
        contains: () => has.includes(want),
        greater_than: () => number(v) > Number(want),
        less_than: () => number(v) < Number(want),
      };
      if (!Object.hasOwn(tests, op)) throw new Unknown(`the search "${criteria.slice(0, 60)}"`);
      ok = tests[op]!();
    }
    if (criteria[p] === ')') p++;
    return ok;
  };
  const ok = one();
  if (p < criteria.trim().length) throw new Unknown(`the search "${criteria.slice(0, 60)}"`);
  return ok;
}
