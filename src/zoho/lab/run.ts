/**
 * Runs a Deluge script, one call to the outside at a time.
 *
 * It is a generator: at each call it stops and hands the call out. Whoever
 * drives it decides what comes back, or that nothing ever does, or that another
 * run goes first. That is what makes every failure possible to try.
 */
import type { Expr, Fn, Program, Stmt } from './parse';
import {
  DMap,
  DTime,
  DelugeError,
  Stopped,
  Unknown,
  method,
  number,
  operate,
  pureFunction,
  text,
  truth,
  type Value,
} from './value';

/** One call to a Zoho service or a web address. */
export interface Call {
  line: number;
  /** "zoho.crm.createRecord", "invokeurl", "sendmail". */
  task: string;
  args: Value[];
  with: Map<string, Value>;
}
export type Running = Generator<Call, Value, Value>;
export interface Run {
  given: Record<string, Value>;
  now: number;
  alerts: string[];
  /** Errors the script caught itself, with their lines. */
  caught?: string[];
  /** When to give up, in clock time. */
  until?: number;
}

/** Zoho's own limit for one run of a function. */
export const MOST_LINES = 200_000;
/** Characters and list items one run may make in all. The lab's own limit, so that no script can fill its memory. */
const MOST_MADE = 20_000_000;

class Return {
  constructor(readonly v: Value) {}
}
const BREAK = Symbol('break');
const CONTINUE = Symbol('continue');
type Out = Return | typeof BREAK | typeof CONTINUE | undefined;

/** "zoho.crm.v8.createRecord" as one name, when that is what the expression is. */
export function pathOf(e: Expr): string | null {
  if (e.t === 'name') return e.name;
  if (e.t !== 'member') return null;
  const of = pathOf(e.of);
  return of && `${of}.${e.name}`;
}
const NOW: Record<string, string> = { today: 'zoho.currentdate', now: 'zoho.currenttime' };
/** Older names, and names with the API version in them, for the same task. */
export const taskName = (path: string) =>
  path
    .replace(/^(zoho\.\w+)\.v\d+(?:_\d+)?\./, '$1.')
    .replace(/^zoho\.crm\.(create|update)$/, 'zoho.crm.$1Record');

export function* runDeluge(program: Program, run: Run): Running {
  let lines = 0;
  let depth = 0;
  let made = 0;

  const line = () => {
    if (++lines > MOST_LINES) throw new Stopped(`It ran more than ${MOST_LINES} lines.`);
    if (run.until && lines % 64 === 0 && Date.now() > run.until)
      throw new Unknown('how to finish this script in time');
  };
  const spend = <V extends Value>(v: V): V => {
    if (typeof v === 'string') made += v.length;
    else if (Array.isArray(v)) made += v.length;
    if (made > MOST_MADE) throw new Stopped('It made too much text for the lab.');
    return v;
  };

  const system = (name: string): Value | undefined => {
    const now = new DTime(run.now);
    const known: Record<string, Value> = {
      'zoho.currenttime': now,
      'zoho.currentdate': method(now, 'toDate', []),
      'zoho.loginuserid': '770000000000900',
      'zoho.adminuserid': '770000000000901',
      'zoho.loginuser': 'user@example.com',
      'zoho.adminuser': 'admin@example.com',
      'zoho.appname': 'app',
      'zoho.ipaddress': '192.0.2.1',
    };
    return known[name];
  };

  function* call(fn: Fn, args: Value[]): Running {
    if (++depth > 30) throw new Stopped('Functions call each other too deeply.');
    const vars = new Map<string, Value>(Object.entries(run.given));
    fn.params.forEach((p, i) => vars.set(p, args[i] ?? run.given[p] ?? null));
    try {
      const out = yield* body(fn.body, vars);
      return out instanceof Return ? out.v : null;
    } finally {
      depth--;
    }
  }

  function* evaluate(e: Expr, vars: Map<string, Value>): Running {
    switch (e.t) {
      case 'lit':
        return e.v;
      case 'name': {
        const v =
          vars.get(e.name) ??
          (vars.has(e.name) ? null : Object.hasOwn(NOW, e.name) ? system(NOW[e.name]!) : undefined);
        if (v === undefined) throw new DelugeError(`Variable '${e.name}' is not defined`);
        return v;
      }
      case 'member': {
        const path = pathOf(e);
        if (path?.startsWith('zoho.')) {
          const v = system(path);
          if (v === undefined) throw new Unknown(path);
          return v;
        }
        const of = yield* evaluate(e.of, vars);
        if (of instanceof DMap) return of.m.get(e.name) ?? null;
        throw new DelugeError(`There is no ${e.name} on this value`);
      }
      case 'index': {
        const of = yield* evaluate(e.of, vars);
        return method(of, 'get', [yield* evaluate(e.at, vars)]);
      }
      case 'map': {
        const m = new DMap();
        for (const [k, v] of e.pairs) m.m.set(text(yield* evaluate(k, vars)), yield* evaluate(v, vars));
        return m;
      }
      case 'list': {
        const l: Value[] = [];
        for (const i of e.items) l.push(yield* evaluate(i, vars));
        return l;
      }
      case 'not':
        return !truth(yield* evaluate(e.e, vars));
      case 'neg':
        return -number(yield* evaluate(e.e, vars));
      case 'bin': {
        const a = yield* evaluate(e.a, vars);
        if (e.op === '&&') return truth(a) && truth(yield* evaluate(e.b, vars));
        if (e.op === '||') return truth(a) || truth(yield* evaluate(e.b, vars));
        return spend(operate(e.op, a, yield* evaluate(e.b, vars)));
      }
      case 'task': {
        const given = new Map<string, Value>();
        for (const [k, v] of e.with) given.set(k, yield* evaluate(v, vars));
        return yield { line: e.line, task: e.task, args: [], with: given };
      }
      case 'call': {
        const path = pathOf(e.fn);
        const root = path?.split('.')[0] ?? '';
        const outside = path !== null && !vars.has(root);
        const args: Value[] = [];
        const own = outside && (program.fns.get(path) ?? program.fns.get(path.replace(/^thisapp\./, '')));
        const pure = outside && pureFunction(path);
        if (own || pure || (outside && root === 'zoho' && !system(path.split('.').slice(0, 2).join('.')))) {
          for (const a of e.args) args.push(yield* evaluate(a, vars));
          if (own) return yield* call(own, args);
          if (pure) return spend(pure(...args));
          return yield { line: e.line, task: taskName(path), args, with: new Map() };
        }
        if (e.fn.t !== 'member') throw new Unknown(`${path ?? 'this'}()`);
        const of = yield* evaluate(e.fn.of, vars);
        for (const a of e.args) args.push(yield* evaluate(a, vars));
        return spend(method(of, e.fn.name, args));
      }
    }
  }

  function* body(stmts: Stmt[], vars: Map<string, Value>): Generator<Call, Out, Value> {
    for (const s of stmts) {
      const out = yield* step(s, vars);
      if (out) return out;
    }
    return undefined;
  }

  function* step(s: Stmt, vars: Map<string, Value>): Generator<Call, Out, Value> {
    line();
    try {
      switch (s.t) {
        case 'do':
        case 'info':
          yield* evaluate(s.e, vars);
          return;
        case 'alert':
          run.alerts.push(text(yield* evaluate(s.e, vars)));
          return;
        case 'cancel':
          run.alerts.push('cancel submit');
          return new Return(null);
        case 'throw': {
          const v = yield* evaluate(s.e, vars);
          if (v instanceof DMap)
            throw new DelugeError(text(v.m.get('message') ?? ''), 'User', v.m.get('data') ?? null);
          throw new DelugeError(text(v), 'User');
        }
        case 'set': {
          let v = yield* evaluate(s.e, vars);
          if (s.op !== '=') v = operate(s.op[0]!, yield* evaluate(s.to, vars), v);
          if (s.to.t === 'name') vars.set(s.to.name, v);
          else if (s.to.t === 'member') {
            const of = yield* evaluate(s.to.of, vars);
            if (!(of instanceof DMap)) throw new DelugeError(`Cannot set ${s.to.name} here`);
            of.m.set(s.to.name, v);
          }
          return;
        }
        case 'return':
          return new Return(s.e ? yield* evaluate(s.e, vars) : null);
        case 'break':
          return BREAK;
        case 'continue':
          return CONTINUE;
        case 'if':
          for (const arm of s.arms)
            if (!arm.when || truth(yield* evaluate(arm.when, vars))) return yield* body(arm.body, vars);
          return;
        case 'while':
          while (truth(yield* evaluate(s.when, vars))) {
            line();
            const out = yield* body(s.body, vars);
            if (out === BREAK) break;
            if (out instanceof Return) return out;
          }
          return;
        case 'each': {
          const of = yield* evaluate(s.of, vars);
          const items = Array.isArray(of) ? [...of] : of instanceof DMap ? [...of.m.keys()] : null;
          if (!items) throw new DelugeError('for each needs a list');
          for (const [i, item] of items.entries()) {
            line();
            vars.set(s.name, s.index ? i : item);
            const out = yield* body(s.body, vars);
            if (out === BREAK) break;
            if (out instanceof Return) return out;
          }
          return;
        }
        case 'insert': {
          const record = new DMap();
          for (const [k, e] of s.fields) record.m.set(k, yield* evaluate(e, vars));
          yield { line: s.line, task: 'insert', args: [s.form, record], with: new Map() };
          return;
        }
        case 'try':
          try {
            return yield* body(s.body, vars);
          } catch (e) {
            if (!(e instanceof DelugeError)) throw e;
            const at = (e as { line?: number }).line ?? s.line;
            run.caught?.push(`line ${at}: ${e.message}`);
            vars.set(
              s.name,
              new DMap(
                new Map<string, Value>([
                  ['message', e.message],
                  ['line', at],
                  ['lineNo', at],
                  ['type', e.by],
                  ['data', e.data],
                ]),
              ),
            );
            return yield* body(s.rescue, vars);
          }
      }
    } catch (e) {
      // The innermost statement knows the line.
      if (e instanceof Error && (e as { line?: number }).line === undefined)
        Object.assign(e, { line: s.line });
      throw e;
    }
  }

  return yield* call(program.main, []);
}
