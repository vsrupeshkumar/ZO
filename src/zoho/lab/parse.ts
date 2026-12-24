/**
 * Reads Deluge, Zoho's scripting language, into a tree the lab can run.
 *
 * Written from Zoho's published language guide. What it does not know it
 * refuses, with the line: a script half understood would be a false "all good".
 */
export class NotUnderstood extends Error {
  constructor(
    readonly line: number,
    message: string,
  ) {
    super(message);
  }
}

interface At {
  line: number;
  /** Offsets into the source, so a repair can be written in the right place. */
  start: number;
  end: number;
}
export type Expr = At &
  (
    | { t: 'lit'; v: string | number | boolean | null }
    | { t: 'name'; name: string }
    | { t: 'member'; of: Expr; name: string }
    | { t: 'call'; fn: Expr; args: Expr[] }
    | { t: 'index'; of: Expr; at: Expr }
    | { t: 'map'; pairs: [Expr, Expr][] }
    | { t: 'list'; items: Expr[] }
    | { t: 'not' | 'neg'; e: Expr }
    | { t: 'bin'; op: string; a: Expr; b: Expr }
    | { t: 'task'; task: string; with: [string, Expr][] }
  );
export type Stmt = At &
  (
    | { t: 'set'; to: Expr; op: string; e: Expr }
    | { t: 'do' | 'info' | 'alert' | 'throw'; e: Expr }
    | { t: 'return'; e: Expr | null }
    | { t: 'if'; arms: { when: Expr | null; body: Stmt[] }[] }
    | { t: 'each'; name: string; index: boolean; of: Expr; body: Stmt[] }
    | { t: 'while'; when: Expr; body: Stmt[] }
    | { t: 'try'; body: Stmt[]; name: string; rescue: Stmt[] }
    | { t: 'break' | 'continue' | 'cancel' }
    | { t: 'insert'; form: string; fields: [string, Expr][] }
  );
type Bare<T> = T extends unknown ? Omit<T, keyof At> : never;
export interface Fn {
  name: string;
  params: string[];
  body: Stmt[];
}
export interface Program {
  source: string;
  /** What runs: the loose statements, or else the first function in the file. */
  main: Fn;
  fns: Map<string, Fn>;
}

type Tok = At & { k: 'num' | 'str' | 'id' | 'op' | 'end'; s: string };

const OPS = ['&&', '||', '==', '!=', '<=', '>=', '+=', '-=', '*=', '/='];
const TASKS = new Set(['invokeurl', 'invokeapi', 'sendmail', 'sendsms']);
/** Keys whose value may be a bare word: `type: POST`, `user: LOGINUSER`. */
const BARE = new Set(['type', 'service', 'user', 'response-format', 'response-decoding']);
const RESERVED = new Set(
  'if else for each in while try catch return info alert throw break continue'.split(' '),
);
/** Deep nesting would overflow the stack of whoever runs this. */
const DEEPEST = 200;

function tokens(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  let line = 1;
  const push = (k: Tok['k'], s: string, start: number, at = line) =>
    out.push({ k, s, start, end: i, line: at });
  while (i < src.length) {
    const c = src[i]!;
    if (c === '\n') {
      line++;
      i++;
    } else if (/[\s\u200b-\u200d\u2060\ufeff]/.test(c)) i++;
    else if (src.startsWith('//', i)) {
      while (i < src.length && src[i] !== '\n') i++;
    } else if (src.startsWith('/*', i)) {
      const end = src.indexOf('*/', i + 2);
      if (end < 0) throw new NotUnderstood(line, 'A comment is never closed.');
      line += src.slice(i, end).split('\n').length - 1;
      i = end + 2;
    } else if (c === '"' || c === "'") {
      const start = i++;
      const at = line;
      let s = '';
      while (src[i] !== c) {
        if (i >= src.length) throw new NotUnderstood(at, 'A text is never closed.');
        if (src[i] === '\n') line++;
        if (src[i] === '\\') {
          const e = src[++i] ?? '';
          s += ({ n: '\n', t: '\t', r: '\r' } as Record<string, string>)[e] ?? e;
          i++;
        } else s += src[i++];
      }
      i++;
      push('str', s, start, at);
    } else if (/\d/.test(c)) {
      const start = i;
      while (/\d/.test(src[i] ?? '')) i++;
      if (src[i] === '.' && /\d/.test(src[i + 1] ?? '')) {
        i++;
        while (/\d/.test(src[i] ?? '')) i++;
      }
      push('num', src.slice(start, i), start);
    } else if (/[A-Za-z_$]/.test(c)) {
      const start = i;
      while (/[\w$]/.test(src[i] ?? '')) i++;
      push('id', src.slice(start, i), start);
    } else {
      const start = i;
      const two = src.slice(i, i + 2);
      const op = OPS.includes(two) ? two : c;
      if (op.length === 1 && !'+-*/%<>=!.,:;(){}[]'.includes(op))
        throw new NotUnderstood(line, `"${c}" is not Deluge the lab knows.`);
      i += op.length;
      push('op', op, start);
    }
  }
  push('end', '', i);
  return out;
}

export function parseDeluge(source: string): Program {
  const toks = tokens(source);
  let p = 0;
  let depth = 0;
  const peek = (n = 0) => toks[Math.min(p + n, toks.length - 1)]!;
  const is = (s: string, n = 0) => (peek(n).k === 'op' || peek(n).k === 'id') && peek(n).s === s;
  const fail = (what: string): never => {
    const t = peek();
    throw new NotUnderstood(t.line, `Expected ${what}, found ${t.k === 'end' ? 'the end' : `"${t.s}"`}.`);
  };
  const take = (s: string) => (is(s) ? toks[p++]! : fail(`"${s}"`));
  const maybe = (s: string) => is(s) && !!toks[p++];
  const id = () => (peek().k === 'id' ? toks[p++]!.s : fail('a name'));
  const deeper = <T>(f: () => T): T => {
    if (++depth > DEEPEST) throw new NotUnderstood(peek().line, 'This is nested too deeply.');
    try {
      return f();
    } finally {
      depth--;
    }
  };
  const from = (t: At): At => ({ line: t.line, start: t.start, end: toks[p - 1]!.end });

  const args = (close: string): Expr[] => {
    const out: Expr[] = [];
    while (!is(close)) {
      const e = expr();
      // collection("Name":"Shawn"): pairs, handed over as a map each.
      out.push(maybe(':') ? { t: 'map', pairs: [[e, expr()]], ...from(e) } : e);
      if (!maybe(',')) break;
    }
    take(close);
    return out;
  };

  /** `invokeurl [ url: … type: POST ]` and its relatives. */
  const task = (t: Tok): Expr => {
    take('[');
    const pairs: [string, Expr][] = [];
    while (!is(']')) {
      let key = id();
      while (is('-') && peek(1).k === 'id') {
        p++;
        key += `-${id()}`;
      }
      take(':');
      const v = peek();
      if (BARE.has(key.toLowerCase()) && v.k === 'id' && !is('.', 1) && !is('(', 1)) {
        p++;
        pairs.push([key.toLowerCase(), { t: 'lit', v: v.s, ...from(v) }]);
      } else pairs.push([key.toLowerCase(), expr()]);
      if (!maybe(',')) maybe(';');
    }
    take(']');
    return { t: 'task', task: t.s.toLowerCase(), with: pairs, ...from(t) };
  };

  const primary = (): Expr => {
    const t = peek();
    if (t.k === 'str') {
      p++;
      return { t: 'lit', v: t.s, ...from(t) };
    }
    if (t.k === 'num') {
      p++;
      // Zoho ids are longer than a JavaScript number can hold, so those stay text.
      const n = Number(t.s);
      return { t: 'lit', v: Number.isInteger(n) && !Number.isSafeInteger(n) ? t.s : n, ...from(t) };
    }
    if (maybe('(')) {
      const e = expr();
      take(')');
      return e;
    }
    if (maybe('{')) {
      if (maybe('}')) return { t: 'map', pairs: [], ...from(t) };
      const first = expr();
      if (!is(':')) {
        const items = [first, ...(maybe(',') ? args('}') : (take('}'), []))];
        return { t: 'list', items, ...from(t) };
      }
      const pairs: [Expr, Expr][] = [];
      for (let k = first; ; k = expr()) {
        take(':');
        pairs.push([k, expr()]);
        if (!maybe(',') || is('}')) break;
      }
      take('}');
      return { t: 'map', pairs, ...from(t) };
    }
    if (t.k !== 'id') return fail('a value');
    p++;
    if (is('[') && TASKS.has(t.s.toLowerCase())) return task(t);
    const word = t.s === 'null' ? null : t.s === 'true' ? true : t.s === 'false' ? false : undefined;
    if (word !== undefined) return { t: 'lit', v: word, ...from(t) };
    return { t: 'name', name: t.s, ...from(t) };
  };

  const postfix = (): Expr => {
    const t = peek();
    let e = primary();
    for (;;) {
      if (maybe('.')) e = { t: 'member', of: e, name: id(), ...from(t) };
      else if (maybe('(')) e = { t: 'call', fn: e, args: args(')'), ...from(t) };
      else if (is('[')) {
        const at = peek().line;
        p++;
        const inside = expr();
        if (!is(']'))
          throw new NotUnderstood(
            at,
            'Fetching Creator records by criteria is not something the lab can run yet.',
          );
        take(']');
        if (inside.t === 'bin')
          throw new NotUnderstood(
            at,
            'Fetching Creator records by criteria is not something the lab can run yet.',
          );
        e = { t: 'index', of: e, at: inside, ...from(t) };
      } else return e;
    }
  };

  const unary = (): Expr =>
    deeper(() => {
      const t = peek();
      if (maybe('!')) return { t: 'not', e: unary(), ...from(t) };
      if (maybe('-')) return { t: 'neg', e: unary(), ...from(t) };
      return postfix();
    });

  const LEVELS = [['||'], ['&&'], ['==', '!='], ['<', '>', '<=', '>='], ['+', '-'], ['*', '/', '%']];
  const binary = (level: number): Expr => {
    if (level === LEVELS.length) return unary();
    const t = peek();
    let a = binary(level + 1);
    while (peek().k === 'op' && LEVELS[level]!.includes(peek().s)) {
      const op = toks[p++]!.s;
      a = { t: 'bin', op, a, b: binary(level + 1), ...from(t) };
    }
    return a;
  };
  const expr = (): Expr => deeper(() => binary(0));

  const block = (): Stmt[] => {
    take('{');
    const out: Stmt[] = [];
    while (!is('}')) {
      if (peek().k === 'end') fail('"}"');
      const s = statement();
      if (s) out.push(s);
    }
    take('}');
    return out;
  };

  const statement = (): Stmt | null =>
    deeper(() => {
      const t = peek();
      if (maybe(';')) return null;
      const done = (s: Bare<Stmt>): Stmt => {
        maybe(';');
        return { ...s, ...from(t) } as Stmt;
      };
      if (is('if') && is('(', 1)) {
        const arms: { when: Expr | null; body: Stmt[] }[] = [];
        do {
          take('if');
          take('(');
          const when = expr();
          take(')');
          arms.push({ when, body: block() });
        } while (is('else') && is('if', 1) && p++ >= 0);
        if (maybe('else')) arms.push({ when: null, body: block() });
        return done({ t: 'if', arms });
      }
      if (is('for') && is('each', 1)) {
        p += 2;
        const index = is('index') && !is('in', 1) && p++ >= 0;
        const name = id();
        take('in');
        const of = expr();
        return done({ t: 'each', name, index, of, body: block() });
      }
      if (is('while') && is('(', 1)) {
        p += 2;
        const when = expr();
        take(')');
        return done({ t: 'while', when, body: block() });
      }
      if (maybe('try')) {
        const body = block();
        take('catch');
        take('(');
        const name = id();
        take(')');
        return done({ t: 'try', body, name, rescue: block() });
      }
      if (maybe('return')) return done({ t: 'return', e: is(';') || is('}') ? null : expr() });
      if (is('cancel') && is('submit', 1)) {
        p += 2;
        return done({ t: 'cancel' });
      }
      if (is('insert') && is('into', 1)) {
        p += 2;
        const form = id();
        take('[');
        const fields: [string, Expr][] = [];
        while (!is(']')) {
          const key = id();
          take('=');
          fields.push([key, expr()]);
          if (!maybe(',')) maybe(';');
        }
        take(']');
        return done({ t: 'insert', form, fields });
      }
      for (const w of ['break', 'continue'] as const) if (is(w) && p++ >= 0) return done({ t: w });
      for (const w of ['info', 'alert', 'throw'] as const)
        if (is(w) && !is('=', 1) && !is('.', 1) && p++ >= 0) return done({ t: w, e: expr() });
      const e = expr();
      const op = ['=', '+=', '-=', '*=', '/='].find((o) => is(o));
      if (!op) return done({ t: 'do', e });
      if (e.t !== 'name' && e.t !== 'member') return fail('a name before the "="');
      p++;
      return done({ t: 'set', to: e, op, e: expr() });
    });

  /** `void automation.name(Int dealId) {`: two names in a row, then a bracket. */
  const declares = () => {
    if (peek().k !== 'id' || peek(1).k !== 'id' || RESERVED.has(peek().s)) return false;
    let n = 2;
    while (is('.', n) && peek(n + 1).k === 'id') n += 2;
    return is('(', n);
  };

  const fns = new Map<string, Fn>();
  const loose: Stmt[] = [];
  while (peek().k !== 'end') {
    if (declares()) {
      p++;
      let name = id();
      while (maybe('.')) name += `.${id()}`;
      take('(');
      const params: string[] = [];
      while (!is(')')) {
        id();
        params.push(id());
        if (!maybe(',')) break;
      }
      take(')');
      fns.set(name, { name, params, body: block() });
    } else {
      const s = statement();
      if (s) loose.push(s);
    }
  }
  const first = [...fns.values()][0];
  if (!loose.length && !first) throw new NotUnderstood(1, 'There is no script here.');
  return { source, fns, main: loose.length ? { name: '', params: [], body: loose } : first! };
}

/** Every expression and statement in a program, for looking things up in it. */
export function* walk(node: unknown): Generator<Expr | Stmt> {
  if (Array.isArray(node)) for (const n of node) yield* walk(n);
  else if (node instanceof Map) for (const n of node.values()) yield* walk(n);
  else if (node && typeof node === 'object') {
    if ('t' in node && 'line' in node) yield node as Expr | Stmt;
    for (const v of Object.values(node)) if (typeof v === 'object') yield* walk(v);
  }
}
