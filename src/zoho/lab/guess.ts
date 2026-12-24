/**
 * A scenario read off the script itself, so a function can be rehearsed with nothing prepared.
 *
 * Every field the script asks for gets a value: what the script compares it
 * with if it does, so that the branch that does the work is taken, and else
 * something that fits its name. It is a guess and is always reported as one.
 */
import { parseDeluge, walk, type Expr, type Stmt } from './parse';
import { pathOf } from './run';
import type { Scenario } from './world';

const SOME_ID = '770000000000001';
const lit = (e: Expr | undefined) => (e?.t === 'lit' ? e.v : undefined);
/** Words the lab's own answers use. A record must not carry them. */
const ANSWERS = new Set(['code', 'status', 'details', 'error']);

const byName = (name: string): unknown => {
  if (/id$/i.test(name) && !/(pa|val|vo|b|gr|m)id$/i.test(name)) return SOME_ID;
  if (/e-?mail/i.test(name)) return 'person@example.com';
  if (/time$/i.test(name)) return '2027-01-20T09:00:00+00:00';
  if (/date|_on$/i.test(name)) return '2027-01-20';
  if (/amount|total|price|rate|percent|discount|quantity|qty|count|days|months|number$/i.test(name))
    return 1000;
  if (/phone|mobile/i.test(name)) return '5550100';
  if (/url|link/i.test(name)) return 'https://example.com/api';
  return `Sample ${name.replace(/_/g, ' ')}`;
};

export function guess(script: string): Scenario {
  const program = parseDeluge(script);
  const all = [...walk([program.main.body, [...program.fns.values()].map((f) => f.body)])];
  const known = new Set(['zoho', 'thisapp', 'today', 'now']);
  for (const f of program.fns.values()) if (f !== program.main) for (const p of f.params) known.add(p);
  for (const n of all) {
    if (n.t === 'set' && n.to.t === 'name') known.add(n.to.name);
    if (n.t === 'each' || n.t === 'try') known.add(n.name);
    // Map(), ifnull(…): a function of Deluge's own, not a value to be given.
    if (n.t === 'call' && n.fn.t === 'name') known.add(n.fn.name);
  }

  const bag: Record<string, unknown> = {};
  /** Stands for "a record like any other here" until the bag is full. */
  const RECORD = {};
  const LIST = {};
  /** Names something is asked of with .get("…"), so what they hold must be a record. */
  const maps = new Set<string>();
  /** Which method is called on a name first. */
  const methods = new Map<string, string>();
  for (const n of all)
    if (n.t === 'call' && n.fn.t === 'member' && n.fn.of.t === 'name') {
      const m = n.fn.name.toLowerCase();
      if (!methods.has(n.fn.of.name)) methods.set(n.fn.of.name, m);
      if (m === 'get' && typeof lit(n.args[0]) === 'string') maps.add(n.fn.of.name);
    }
  const wants: Record<string, unknown> = {};
  /** action = x.get("action"): asking about the name is asking about the field. */
  const alias = new Map<string, Expr>();
  for (const n of all)
    if (n.t === 'set' && n.to.t === 'name' && n.op === '=' && !alias.has(n.to.name))
      alias.set(n.to.name, n.e);
  /** The field an expression reads: x.get("Stage"), or input.Stage, even inside ifnull(…, ""). */
  const field = (e: Expr | undefined, deep = 0): string | undefined => {
    if (e?.t === 'name') return deep < 4 ? field(alias.get(e.name), deep + 1) : undefined;
    if (e?.t === 'member' && e.of.t === 'name' && !known.has(e.of.name)) return e.name;
    if (e?.t !== 'call') return undefined;
    const name = e.fn.t === 'member' ? e.fn.name.toLowerCase() : pathOf(e.fn);
    if (name === 'ifnull') return field(e.args[0], deep);
    if (e.fn.t !== 'member') return undefined;
    if (name === 'get' || name === 'getjson')
      return typeof lit(e.args[0]) === 'string' ? String(lit(e.args[0])) : undefined;
    return /^(to|trim)/.test(name ?? '') ? field(e.fn.of, deep) : undefined;
  };
  const want = (k: string | undefined, v: unknown) => {
    if (k !== undefined && !(k in wants)) wants[k] = v;
  };
  for (const n of all) {
    const k = n.t === 'name' ? undefined : field(n as Expr);
    if (k !== undefined && !ANSWERS.has(k)) bag[k] ??= byName(k);
    if (n.t === 'bin')
      for (const [a, b] of [
        [n.a, n.b],
        [n.b, n.a],
      ]) {
        const v = lit(b);
        if (v === undefined || v === null || v === '') continue;
        if (n.op === '==') want(field(a), v);
        else if (typeof v === 'number' && /[<>]/.test(n.op))
          want(field(a), n.op.startsWith('>') === (a === n.a) ? v + 1 : v - 1);
      }
    if (n.t === 'if') for (const arm of n.arms) if (arm.when) want(field(arm.when), true);
    if (n.t === 'each')
      want(
        field(n.of),
        n.of.t === 'call' && n.of.fn.t === 'member' && /^tojsonlist$/i.test(n.of.fn.name)
          ? LIST
          : maps.has(n.name)
            ? [RECORD]
            : ['A', 'B'],
      );
    if (n.t === 'set' && n.to.t === 'name' && maps.has(n.to.name)) want(field(n.e), RECORD);
    // x.get("Products").toList(";") and x.get("Owner").get("name")
    if (n.t === 'call' && n.fn.t === 'member') {
      const outer = field(n.fn.of);
      if (/^tolist$/i.test(n.fn.name))
        want(outer, `A${typeof lit(n.args[0]) === 'string' ? lit(n.args[0]) : ','}B`);
      // The text of a list, which the script turns into one.
      if (/^tojsonlist$/i.test(n.fn.name)) want(outer, LIST);
      const inner = lit(n.args[0]);
      if (
        /^get$/i.test(n.fn.name) &&
        n.fn.of.t === 'call' &&
        outer !== undefined &&
        typeof inner === 'string'
      )
        want(outer, { [inner]: byName(inner) });
    }
  }
  for (const [k, v] of Object.entries(wants)) if (!ANSWERS.has(k)) bag[k] = v;
  const flat = Object.fromEntries(
    Object.entries(bag).filter(([, v]) => v !== RECORD && v !== LIST && !Array.isArray(v)),
  );
  // Two levels down is as far as a script usually reaches: a deal's lines, and the product on each.
  const holding = (inner: Record<string, unknown>) =>
    Object.fromEntries(
      Object.entries(bag).map(([k, v]) => [
        k,
        v === RECORD ? inner : v === LIST || (Array.isArray(v) && v[0] === RECORD) ? [inner] : v,
      ]),
    );
  Object.assign(bag, holding(holding(flat)));

  const given: Record<string, unknown> = {};
  for (const p of program.main.params) given[p] = byName(p);
  for (const n of all)
    if (n.t === 'member' && n.of.t === 'name' && !known.has(n.of.name) && !(n.of.name in given)) {
      const m = methods.get(n.of.name);
      if (m === 'tomap') given[n.of.name] = JSON.stringify(bag);
      else if (m === undefined || m.startsWith('get')) given[n.of.name] = bag;
    }
  for (const n of all)
    if (n.t === 'name' && !known.has(n.name) && !program.fns.has(n.name)) given[n.name] ??= byName(n.name);

  const records: Record<string, Record<string, unknown>[]> = {};
  const variables: Record<string, string> = {};
  /** Calls whose first result is used without looking whether there is one. */
  const taken = new Set<Expr | Stmt>();
  for (const n of all)
    if (n.t === 'call' && n.fn.t === 'member' && n.fn.name === 'get' && lit(n.args[0]) === 0)
      for (const m of walk(n.fn.of)) taken.add(m);
  for (const n of all) {
    if (n.t !== 'call') continue;
    const task = /^zoho\.(\w+)\.(?:v\d+\w*\.)?(\w+)$/.exec(pathOf(n.fn) ?? '');
    if (!task) continue;
    if (task[2] === 'getOrgVariable')
      variables[String(lit(n.args[0]))] = String(byName(String(lit(n.args[0]))));
    // getRecords("Items",org,"zcrm_product_id=" + …).get("items").get(0): it counts on finding one.
    const by = [...walk(n.args[2])]
      .map((x) => /^(\w+)=$/.exec(String(lit(x as Expr) ?? ''))?.[1])
      .find(Boolean);
    if (task[2] === 'getRecords' && by && taken.has(n) && typeof lit(n.args[0]) === 'string')
      records[`${task[1]}.${String(lit(n.args[0]))}`] = [{ ...bag, id: SOME_ID, [by]: byName(by) }];
    if (!/^(getRecord|update)/.test(task[2]!)) continue;
    const module = lit(n.args[task[1] === 'creator' ? 2 : task[1] === 'desk' ? 1 : 0]);
    // What a list finds decides nothing here: an empty one is the first run, when the work gets done.
    if (typeof module === 'string' && !/^getRecords$/.test(task[2]!))
      records[`${task[1]}.${module}`] = [{ ...bag, id: SOME_ID }];
  }
  return { about: 'Guessed from the script', given, records, variables, web: [{ url: '', reply: bag }] };
}
