/** Deluge's values, and the built-in functions on them. */
import { createHash } from 'node:crypto';

export class DMap {
  constructor(readonly m = new Map<string, Value>()) {}
}
export class DTime {
  constructor(
    readonly ms: number,
    readonly dateOnly = false,
  ) {}
}
export type Value = string | number | boolean | null | DMap | Value[] | DTime;

/** Something the running script did wrong. Deluge's try and catch can catch it. */
export class DelugeError extends Error {
  constructor(
    message: string,
    readonly by: 'User' | 'System' = 'System',
    readonly data: Value = null,
  ) {
    super(message);
  }
}
/** Something the lab cannot do. Nothing catches it, so it can never pass for a result. */
export class Unknown extends Error {}
/** The script used up what it may use. Zoho stops such a run, and try and catch cannot stop that. */
export class Stopped extends Error {}

const BIGGEST = 200_000;
const MANY = 20_000;

const two = (n: number) => String(n).padStart(2, '0');
const MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
function timeText(t: DTime, pattern = t.dateOnly ? 'yyyy-MM-dd' : "yyyy-MM-dd'T'HH:mm:ss'+00:00'"): string {
  const d = new Date(t.ms);
  const part: Record<string, string> = {
    yyyy: String(d.getUTCFullYear()),
    yy: String(d.getUTCFullYear()).slice(2),
    MMMM: d.toLocaleString('en-US', { month: 'long', timeZone: 'UTC' }),
    MMM: MONTHS[d.getUTCMonth()]!,
    MM: two(d.getUTCMonth() + 1),
    dd: two(d.getUTCDate()),
    HH: two(d.getUTCHours()),
    hh: two(d.getUTCHours() % 12 || 12),
    mm: two(d.getUTCMinutes()),
    ss: two(d.getUTCSeconds()),
    a: d.getUTCHours() < 12 ? 'AM' : 'PM',
  };
  return pattern.replace(/'([^']*)'|yyyy|yy|MMMM|MMM|MM|dd|HH|hh|mm|ss|a/g, (m, q) => q ?? part[m] ?? m);
}

/** As JSON text. A list held twice is written twice, so the length is what must be limited. */
export function json(v: Value): string {
  let size = 0;
  const go = (x: Value, deep: number): string => {
    if (deep > 60) throw new Stopped('A value is nested too deeply.');
    const s =
      x instanceof DMap
        ? `{${[...x.m].map(([k, y]) => `${JSON.stringify(k)}:${go(y, deep + 1)}`).join(',')}}`
        : Array.isArray(x)
          ? `[${x.map((y) => go(y, deep + 1)).join(',')}]`
          : x instanceof DTime
            ? JSON.stringify(timeText(x))
            : JSON.stringify(x);
    if ((size += s.length) > BIGGEST * 10) throw new Stopped('A value grew too large.');
    return s;
  };
  return go(v, 0);
}
export const text = (v: Value): string =>
  typeof v === 'string' ? v : v instanceof DTime ? timeText(v) : json(v);

/** Plain JSON into Deluge's values. */
export function toValue(x: unknown): Value {
  if (Array.isArray(x)) return x.map(toValue);
  if (x && typeof x === 'object')
    return new DMap(new Map(Object.entries(x).map(([k, v]) => [k, toValue(v)])));
  return typeof x === 'string' || typeof x === 'number' || typeof x === 'boolean' ? x : null;
}
export const copy = <V extends Value>(v: V): V => toValue(JSON.parse(json(v))) as V;

const parsed = (s: string): Value => {
  try {
    return toValue(JSON.parse(s));
  } catch {
    throw new DelugeError(`"${s.slice(0, 40)}" is not JSON`);
  }
};
export const number = (v: Value): number => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  if (Number.isNaN(n))
    throw new DelugeError(`${v === null ? 'null' : `"${text(v).slice(0, 40)}"`} is not a number`);
  return n;
};
/** Ids stay text when they are too long for a number, so none is ever rounded into another. */
const long = (v: Value): Value => {
  const s = typeof v === 'string' ? v.trim() : v;
  if (typeof s === 'string' && /^\d{16,}$/.test(s)) return s;
  return Math.trunc(number(s));
};
const same = (a: Value, b: Value): boolean => {
  if (a === null || b === null) return a === b;
  if (typeof a === 'object' || typeof b === 'object') return text(a) === text(b);
  return a === b || String(a) === String(b);
};
export const truth = (v: Value): boolean => {
  if (typeof v === 'boolean') return v;
  if (v === 'true' || v === 'false') return v === 'true';
  throw new DelugeError('A condition is neither true nor false');
};
const empty = (v: Value) =>
  v === null || v === '' || (Array.isArray(v) && !v.length) || (v instanceof DMap && !v.m.size);
const limited = (s: string): string => {
  if (s.length > BIGGEST) throw new Stopped('A text grew too long.');
  return s;
};

export function operate(op: string, a: Value, b: Value): Value {
  if (op === '==') return same(a, b);
  if (op === '!=') return !same(a, b);
  if (op === '+' && (typeof a === 'string' || typeof b === 'string')) {
    if (
      typeof a !== 'string' ||
      typeof b !== 'string' ||
      /\D/.test(a) ||
      /\D/.test(b) ||
      a === '' ||
      b === ''
    )
      return limited(text(a) + text(b));
    return limited(a + b);
  }
  const [x, y] = a instanceof DTime && b instanceof DTime ? [a.ms, b.ms] : [number(a), number(b)];
  if ((op === '/' || op === '%') && y === 0) throw new DelugeError('Divided by zero');
  const does: Record<string, () => Value> = {
    '+': () => x + y,
    '-': () => x - y,
    '*': () => x * y,
    '/': () => x / y,
    '%': () => x % y,
    '<': () => x < y,
    '>': () => x > y,
    '<=': () => x <= y,
    '>=': () => x >= y,
  };
  return does[op]!();
}

/** A pattern that repeats a group can take forever, so the lab does not run one. */
const pattern = (s: string, length: number, flags = ''): RegExp => {
  const repeats = (s.match(/[*+?{]/g) ?? []).length;
  if (/\)[*+?{]/.test(s) || /\\[1-9k]/.test(s) || length ** (repeats + 1) > 1e7)
    throw new Unknown(`the pattern "${s.slice(0, 60)}" on a text this long`);
  try {
    return new RegExp(s, flags);
  } catch {
    throw new DelugeError(`"${s}" is not a pattern`);
  }
};
const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

type Fn = (...a: Value[]) => Value;
const FREE: Record<string, Fn> = {
  map: () => new DMap(),
  list: () => [],
  collection: (...a) =>
    a.length && a.every((x) => x instanceof DMap)
      ? new DMap(new Map(a.flatMap((x) => [...(x as DMap).m])))
      : a,
  ifnull: (a = null, b = null) => (a === null ? b : a),
  isnull: (a = null) => a === null,
  isempty: (a = null) => empty(a),
  isblank: (a = null) => empty(a),
  if: (c = null, a = null, b = null) => (truth(c) ? a : b),
  encodeurl: (s = '') => encodeURIComponent(text(s)),
  max: (a = null, b = null) => Math.max(number(a), number(b)),
  min: (a = null, b = null) => Math.min(number(a), number(b)),
  abs: (a = null) => Math.abs(number(a)),
  ceil: (a = null) => Math.ceil(number(a)),
  floor: (a = null) => Math.floor(number(a)),
  tostring: (a = null) => text(a),
  tolong: (a = null) => long(a),
};
const hash =
  (kind: string): Fn =>
  (s = '') =>
    createHash(kind).update(text(s)).digest('hex');
const PURE: Record<string, Fn> = {
  'zoho.encryption.md5': hash('md5'),
  'zoho.encryption.sha1': hash('sha1'),
  'zoho.encryption.sha256': hash('sha256'),
  'zoho.encryption.base64encode': (s = '') => Buffer.from(text(s)).toString('base64'),
  'zoho.encryption.base64decode': (s = '') => Buffer.from(text(s), 'base64').toString('utf8'),
  'zoho.encryption.urlencode': (s = '') => encodeURIComponent(text(s)),
};
/** A function that needs nothing from outside, by its full name. */
export const pureFunction = (name: string): Fn | undefined => {
  const k = name.toLowerCase();
  return Object.hasOwn(FREE, k) ? FREE[k] : Object.hasOwn(PURE, k) ? PURE[k] : undefined;
};

const MAP: Record<string, (m: Map<string, Value>, ...a: Value[]) => Value> = {
  insert: (m, ...a) => {
    for (const x of a) MAP.putall!(m, x);
    return null;
  },
  put: (m, k = null, v = null) => {
    if (m.size > MANY) throw new Stopped('A map grew too large.');
    m.set(text(k), v);
    return null;
  },
  get: (m, k = null) => m.get(text(k)) ?? null,
  getjson: (m, k = null) => m.get(text(k)) ?? null,
  putall: (m, o = null) => {
    if (o instanceof DMap) for (const [k, v] of o.m) m.set(k, v);
    return null;
  },
  containkey: (m, k = null) => m.has(text(k)),
  containskey: (m, k = null) => m.has(text(k)),
  containvalue: (m, v = null) => [...m.values()].some((x) => same(x, v)),
  remove: (m, k = null) => {
    const v = m.get(text(k)) ?? null;
    m.delete(text(k));
    return v;
  },
  size: (m) => m.size,
  keys: (m) => [...m.keys()],
  values: (m) => [...m.values()],
  clear: (m) => (m.clear(), null),
};
const LIST: Record<string, (l: Value[], ...a: Value[]) => Value> = {
  insert: (l, ...a) => LIST.addall!(l, a),
  add: (l, v = null) => {
    if (l.length > MANY) throw new Stopped('A list grew too large.');
    l.push(v);
    return null;
  },
  addall: (l, o = null) => {
    if (!Array.isArray(o)) throw new DelugeError('addAll needs a list');
    if (l.length + o.length > MANY) throw new Stopped('A list grew too large.');
    l.push(...o);
    return null;
  },
  get: (l, i = null) => {
    const n = number(i);
    if (n < 0 || n >= l.length) throw new DelugeError(`Given index ${n} is greater than the list size`);
    return l[n] ?? null;
  },
  size: (l) => l.length,
  contains: (l, v = null) => l.some((x) => same(x, v)),
  indexof: (l, v = null) => l.findIndex((x) => same(x, v)),
  remove: (l, i = null) => l.splice(number(i), 1)[0] ?? null,
  removeelement: (l, v = null) => {
    const i = l.findIndex((x) => same(x, v));
    if (i >= 0) l.splice(i, 1);
    return null;
  },
  distinct: (l) => l.filter((x, i) => l.findIndex((y) => same(x, y)) === i),
  sublist: (l, a = 0, b = null) => l.slice(number(a), b === null ? undefined : number(b)),
  sort: (l, up = true) =>
    [...l].sort(
      (a, b) =>
        (typeof a === 'number' && typeof b === 'number' ? a - b : text(a).localeCompare(text(b))) *
        (up === false ? -1 : 1),
    ),
  tostring: (l, by) => (by === undefined ? json(l) : l.map(text).join(text(by))),
  tojsonlist: (l) => l,
  tolist: (l) => l,
};
const TEXT: Record<string, (s: string, ...a: Value[]) => Value> = {
  length: (s) => s.length,
  trim: (s) => s.trim(),
  touppercase: (s) => s.toUpperCase(),
  tolowercase: (s) => s.toLowerCase(),
  contains: (s, x = '') => s.includes(text(x)),
  containsignorecase: (s, x = '') => s.toLowerCase().includes(text(x).toLowerCase()),
  equalsignorecase: (s, x = '') => s.toLowerCase() === text(x).toLowerCase(),
  startswith: (s, x = '') => s.startsWith(text(x)),
  endswith: (s, x = '') => s.endsWith(text(x)),
  indexof: (s, x = '') => s.indexOf(text(x)),
  lastindexof: (s, x = '') => s.lastIndexOf(text(x)),
  substring: (s, a = 0, b = null) => s.slice(number(a), b === null ? undefined : number(b)),
  subtext: (s, a = 0, b = null) => s.slice(number(a), b === null ? undefined : number(b)),
  getprefix: (s, x = '') => (s.includes(text(x)) ? s.slice(0, s.indexOf(text(x))) : null),
  getsuffix: (s, x = '') => (s.includes(text(x)) ? s.slice(s.indexOf(text(x)) + text(x).length) : null),
  remove: (s, x = '') => s.split(text(x)).join(''),
  replaceall: (s, a = '', b = '', literal = false) =>
    limited(
      s.replace(literal === true ? new RegExp(escaped(text(a)), 'g') : pattern(text(a), s.length, 'g'), () =>
        text(b),
      ),
    ),
  replacefirst: (s, a = '', b = '') => s.replace(pattern(text(a), s.length), () => text(b)),
  matches: (s, a = '') => pattern(`^(?:${text(a)})$`, s.length).test(s),
  isnumber: (s) => s.trim() !== '' && !Number.isNaN(Number(s)),
  tolist: (s, by = ',') => (s === '' ? [] : s.split(text(by))),
  tomap: (s) => {
    const v = parsed(s);
    if (!(v instanceof DMap)) throw new DelugeError('This text is not a map');
    return v;
  },
  tojsonlist: (s) => {
    const v = parsed(s);
    if (!Array.isArray(v)) throw new DelugeError('This text is not a list');
    return v;
  },
  get: (s, k = null) => MAP.get!((TEXT.tomap!(s) as DMap).m, k),
  getjson: (s, k = null) => MAP.get!((TEXT.tomap!(s) as DMap).m, k),
};
const DAY = 86_400_000;
const TIME: Record<string, (t: DTime, ...a: Value[]) => Value> = {
  addday: (t, n = null) => new DTime(t.ms + number(n) * DAY, t.dateOnly),
  addhour: (t, n = null) => new DTime(t.ms + number(n) * 3_600_000),
  addminutes: (t, n = null) => new DTime(t.ms + number(n) * 60_000),
  addmonth: (t, n = null) => {
    const d = new Date(t.ms);
    return new DTime(d.setUTCMonth(d.getUTCMonth() + number(n)), t.dateOnly);
  },
  todate: (t) => new DTime(Math.floor(t.ms / DAY) * DAY, true),
  getyear: (t) => new Date(t.ms).getUTCFullYear(),
  getmonth: (t) => new Date(t.ms).getUTCMonth() + 1,
  getday: (t) => new Date(t.ms).getUTCDate(),
  tolong: (t) => t.ms,
  tostring: (t, p) => timeText(t, p === undefined ? undefined : text(p)),
};
const DATE = /^\d{4}-\d\d-\d\d/;
const ANY: Record<string, (v: Value, ...a: Value[]) => Value> = {
  tostring: (v) => text(v),
  tolong: long,
  tonumber: (v) => number(v),
  todecimal: (v) => number(v),
  round: (v, n = 0) => Number(number(v).toFixed(number(n))),
  abs: (v) => Math.abs(number(v)),
  ceil: (v) => Math.ceil(number(v)),
  floor: (v) => Math.floor(number(v)),
  isempty: empty,
  isnull: (v) => v === null,
  tomap: (v) => {
    if (v instanceof DMap) return v;
    throw new DelugeError('This is not a map');
  },
  totime: (v) => {
    const s = text(v);
    const ms = Date.parse(
      DATE.test(s) ? s.replace(' ', 'T') + (/(Z|[+-]\d\d:?\d\d)$/.test(s) || s.length < 11 ? '' : 'Z') : '',
    );
    if (Number.isNaN(ms)) throw new DelugeError(`"${s.slice(0, 40)}" is not a time the lab can read`);
    return new DTime(ms);
  },
  todate: (v) => {
    const ms = Date.parse(DATE.test(text(v)) ? text(v) : '');
    if (Number.isNaN(ms)) throw new DelugeError(`"${text(v).slice(0, 40)}" is not a date the lab can read`);
    return new DTime(Math.floor(ms / DAY) * DAY, true);
  },
};
const own = <T>(t: Record<string, T>, k: string): T | undefined => (Object.hasOwn(t, k) ? t[k] : undefined);

export function method(of: Value, name: string, args: Value[]): Value {
  const k = name.toLowerCase();
  if (of === null) {
    if (k === 'isnull' || k === 'isempty') return true;
    throw new DelugeError(`Null value found: nothing to call ${name}() on`);
  }
  const f =
    of instanceof DMap
      ? own(MAP, k) && ((...a: Value[]) => own(MAP, k)!(of.m, ...a))
      : Array.isArray(of)
        ? own(LIST, k) && ((...a: Value[]) => own(LIST, k)!(of, ...a))
        : of instanceof DTime
          ? own(TIME, k) && ((...a: Value[]) => own(TIME, k)!(of, ...a))
          : typeof of === 'string'
            ? own(TEXT, k) && ((...a: Value[]) => own(TEXT, k)!(of, ...a))
            : undefined;
  if (f) return f(...args);
  const any = own(ANY, k);
  if (any) return any(of, ...args);
  if ([MAP, LIST, TEXT, TIME].some((t) => Object.hasOwn(t, k)))
    throw new DelugeError(`${name}() does not work on ${Array.isArray(of) ? 'a list' : typeof of}`);
  throw new Unknown(`${name}()`);
}
