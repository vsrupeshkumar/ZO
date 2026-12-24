/**
 * Breaks a Zoho automation in every place it can break, and says what is left behind.
 *
 * Every call to the outside is a place where things go wrong. For each one the
 * lab refuses it, loses it, loses only the answer, and stops the script right
 * after. Then the same event runs again, as it does when somebody presses the
 * button twice or edits the record. It also lets two runs overlap at every pair
 * of calls. What is left must be what one undisturbed run leaves.
 *
 * Nothing here is random and no model is asked, so the same script and scenario
 * give the same findings.
 */
import { parseDeluge, type Program } from './parse';
import { runDeluge, type Call, type Running } from './run';
import { DMap, DelugeError, Stopped, Unknown, text, toValue, type Value } from './value';
import { World, describe, withoutIds, type Made, type Scenario } from './world';

/** The lab met something it cannot run. It says so instead of guessing. */
export class CannotRehearse extends Error {
  constructor(
    readonly line: number,
    message: string,
  ) {
    super(message);
  }
}

export type Fault = 'refused' | 'lost' | 'unheard' | 'stopped';
export type Problem = 'twice' | 'never' | 'different' | 'silent' | 'wrong';
export interface Finding {
  problem: Problem;
  kind: Made['kind'];
  line: number;
  what: string;
  /** How many of the failures tried end this way. */
  cases: number;
  /** The first of them, step by step. The plainest failures are tried first. */
  story: string[];
  /** The amount on the extra record, if it has one. */
  amount?: number;
}
export interface Rehearsal {
  about: string;
  /** Errors the script caught by itself in the undisturbed run. The scenario may not be what it expects. */
  caught: string[];
  /** Calls to the outside in one undisturbed run. */
  calls: number;
  /** Those calls, in order. */
  outside: { line: number; what: string }[];
  tried: number;
  /** Failures there was no time for. Never hidden: "no findings" would mean less. */
  skipped: number;
  /** Failures tried that leave money or records wrong. */
  bad: number;
  findings: Finding[];
  tries: Try[];
}
/** One failure tried, for drawing the map of them. */
export interface Try {
  plan: Plan;
  bad: boolean;
}

const START = Date.UTC(2027, 0, 15, 9, 0, 0);
/** The next day, so that dates show up as moving too. */
const LATER = START + 86_400_000 + 7 * 60_000;
/** A run that calls out more often than this makes too many failures to try. */
const MOST_CALLS = 150;

export interface Plan {
  /** Run 1 meets this at its nth call, counting from 0. */
  fault?: { at: number; how: Fault };
  /** Run it again afterwards. */
  again?: boolean;
  /** The other run gets in after a calls, and holds the floor for b. */
  overlap?: { a: number; b: number };
  lagging?: boolean;
}
interface Ended {
  how: 'done' | 'failed' | 'stopped';
  why: string;
  /** What whoever started it was told. */
  told: string;
}
interface Fact {
  key: string;
  body: string;
  made: Made;
  amount?: number;
}
interface Played {
  world: World;
  ends: Ended[];
  calls: number;
  story: string[];
  caught: string[];
  outside: { line: number; what: string }[];
}

export interface Limits {
  most?: number;
  /** Milliseconds. */
  time?: number;
}

function play(program: Program, s: Scenario, plan: Plan, until: number, now = START): Played {
  const world = new World(s);
  const story: string[] = [];
  const both = !!plan.overlap;
  let calls = 0;
  const outside: { line: number; what: string }[] = [];

  class One {
    readonly alerts: string[] = [];
    readonly caught: string[] = [];
    readonly it: Running;
    ended: Ended | null = null;
    private n = 0;
    private waiting: Call | null = null;
    constructor(readonly run: number) {
      const given = Object.fromEntries(Object.entries(s.given ?? {}).map(([k, v]) => [k, toValue(v)]));
      // The second of two overlapping runs starts in the same moment.
      this.it = runDeluge(program, {
        given,
        now: run === 2 && !both ? now + 7 * 60_000 : now,
        alerts: this.alerts,
        caught: this.caught,
        until,
      });
      this.advance(() => this.it.next());
    }
    private advance(f: () => IteratorResult<Call, Value>) {
      try {
        let r = f();
        // A setting, not a call that can go missing.
        while (!r.done && r.value.task === 'zoho.crm.getOrgVariable')
          r = this.it.next(world.perform(r.value));
        this.waiting = r.done ? null : r.value;
        if (r.done) this.ended = { how: 'done', why: '', told: `${text(r.value)}|${this.alerts.join('|')}` };
      } catch (e) {
        this.waiting = null;
        const line = (e as { line?: number }).line ?? 1;
        if (e instanceof Unknown) throw new CannotRehearse(line, `The lab does not know ${e.message}.`);
        // JavaScript's own complaints: a text that cannot be encoded, a number out of range.
        if (e instanceof RangeError || e instanceof TypeError || e instanceof URIError)
          throw new CannotRehearse(line, `The lab cannot run this line (${e.message}).`);
        if (!(e instanceof DelugeError || e instanceof Stopped)) throw e;
        this.ended = {
          how: e instanceof Stopped ? 'stopped' : 'failed',
          why: `line ${line}: ${e.message}`,
          told: '',
        };
      }
    }
    /** One call to the outside. */
    step() {
      const c = this.waiting;
      if (!c || this.ended) return;
      const n = this.n++;
      if (n >= MOST_CALLS)
        throw new CannotRehearse(
          c.line,
          `This calls out more than ${MOST_CALLS} times. Use a scenario with fewer records.`,
        );
      if (this.run === 1) calls++;
      world.run = this.run;
      let what: string;
      try {
        what = describe(c);
      } catch (e) {
        if (e instanceof Unknown) throw new CannotRehearse(c.line, `The lab does not know ${e.message}.`);
        throw e;
      }
      if (this.run === 1) outside.push({ line: c.line, what });
      const who = both ? `Run ${this.run === 1 ? 'A' : 'B'}, line` : 'Line';
      const note = (end: string) => {
        if (story.length < 60 && (world.changes(c) || end !== 'done'))
          story.push(`${who} ${c.line}: ${what}: ${end}.`);
      };
      const how = this.run === 1 && plan.fault?.at === n ? plan.fault.how : null;
      if (how === 'refused') {
        note('Zoho refuses');
        return this.advance(() => this.it.next(world.refusal(c)));
      }
      if (how === 'lost') {
        note('the request never arrives');
        return this.advance(() => this.it.throw(new DelugeError('Socket timeout')));
      }
      let v: Value;
      try {
        v = world.perform(c);
      } catch (e) {
        if (e instanceof Unknown) throw new CannotRehearse(c.line, `The lab does not know ${e.message}.`);
        const known = e instanceof DelugeError ? e : new DelugeError('The call could not be made');
        note('it fails');
        return this.advance(() => this.it.throw(known));
      }
      if (how === 'unheard') {
        note('done, but the answer is lost');
        return this.advance(() => this.it.throw(new DelugeError('Socket timeout')));
      }
      if (how === 'stopped') {
        note('done, and then the script is stopped');
        this.ended = { how: 'stopped', why: 'it ran out of time', told: '' };
        return;
      }
      note(
        v instanceof DMap && v.m.get('code') === 'DUPLICATE_DATA'
          ? 'already there, so nothing is added'
          : 'done',
      );
      this.advance(() => this.it.next(v));
    }
    finish(most = Infinity) {
      for (let i = 0; i < most && !this.ended; i++) this.step();
    }
  }

  const first = new One(1);
  const runs = [first];
  if (plan.overlap) {
    const second = new One(2);
    runs.push(second);
    first.finish(plan.overlap.a);
    second.finish(plan.overlap.b);
    first.finish();
    second.finish();
  } else {
    first.finish();
    if (plan.again) {
      story.push(
        first.ended!.how === 'failed'
          ? 'The script fails. The same event runs again.'
          : 'The same event runs again.',
      );
      world.lagging = !!plan.lagging;
      if (plan.lagging) story.push('CRM search does not show the new records yet.');
      const second = new One(2);
      runs.push(second);
      second.finish();
    }
  }
  return { world, ends: runs.map((r) => r.ended!), calls, story, caught: first.caught, outside };
}

const amountOf = (f: Map<string, Value>): number | undefined => {
  for (const k of ['total', 'amount', 'Amount', 'Grand_Total', 'rate']) {
    const n = Number(f.get(k) ?? NaN);
    if (n > 0) return n;
  }
  const items = f.get('line_items');
  if (!Array.isArray(items)) return undefined;
  const sum = items.reduce<number>(
    (n, i) => n + (i instanceof DMap ? Number(i.m.get('rate') ?? 0) * Number(i.m.get('quantity') ?? 1) : 0),
    0,
  );
  return sum > 0 ? sum : undefined;
};

/** What a run left behind: one line for each record made, field changed and message sent. */
function factsOf(w: World, moving: Set<string>): Fact[] {
  const out: Fact[] = [];
  for (const [store, rows] of w.rows)
    for (const [id, r] of rows) {
      if (r.made) {
        const amount = amountOf(r.fields);
        out.push({
          key: `${store}|${r.made.line}`,
          body: [...r.fields]
            .filter(([k]) => !moving.has(`${store}|${r.made!.line}|${k}`))
            .map(([k, v]) => `${k}=${withoutIds(text(v))}`)
            .sort()
            .join('\n'),
          made: r.made,
          ...(amount === undefined ? {} : { amount }),
        });
      }
      for (const [k, made] of r.wrote) {
        const at = `${store}|${withoutIds(id)}|${k}`;
        const moves = moving.has(at);
        out.push({ key: at, body: moves ? '' : withoutIds(text(r.fields.get(k) ?? null)), made });
      }
    }
  for (const m of w.sent) {
    const at = `sent|${m.made.line}|${m.made.what}`;
    out.push({ key: at, body: moving.has(at) ? '' : withoutIds(m.body), made: m.made });
  }
  return out;
}

/** What differs between two undisturbed runs at different times: dates, mostly. It proves nothing about a failure. */
function movingParts(a: World, b: World): Set<string> {
  const moving = new Set<string>();
  for (const [store, rows] of a.rows)
    for (const [id, r] of rows)
      for (const [k, v] of r.fields)
        if (text(b.rows.get(store)?.get(id)?.fields.get(k) ?? null) !== text(v))
          moving.add(r.made ? `${store}|${r.made.line}|${k}` : `${store}|${withoutIds(id)}|${k}`);
  a.sent.forEach((m, i) => {
    if (b.sent[i]?.body !== m.body) moving.add(`sent|${m.made.line}|${m.made.what}`);
  });
  return moving;
}

function compare(want: Fact[], got: Fact[]): { problem: 'twice' | 'never' | 'different'; fact: Fact }[] {
  const left = [...got];
  const missing = want.filter((w) => {
    const i = left.findIndex((g) => g.key === w.key && g.body === w.body);
    if (i >= 0) left.splice(i, 1);
    return i < 0;
  });
  const out: { problem: 'twice' | 'never' | 'different'; fact: Fact }[] = [];
  for (const m of missing) {
    const i = left.findIndex((g) => g.key === m.key);
    if (i >= 0) out.push({ problem: 'different', fact: left.splice(i, 1)[0]! });
    else out.push({ problem: 'never', fact: m });
  }
  for (const g of left)
    out.push({ problem: want.some((w) => w.key === g.key) ? 'twice' : 'different', fact: g });
  return out;
}

const ORDER = { money: 0, record: 1, web: 2, message: 3 };

/** What one undisturbed run leaves, for telling whether a changed script still does the same job. */
export function result(script: string, s: Scenario, without: string[], until = Date.now() + 5_000) {
  const program = parseDeluge(script);
  const clean = play(program, s, {}, until);
  const moving = movingParts(clean.world, play(program, s, {}, until, LATER).world);
  const leaves = factsOf(clean.world, new Set())
    .map(
      (f) =>
        `${f.key.replace(/\|\d+(?=\||$)/, '')}\n${f.body
          .split('\n')
          .filter((x) => !without.some((w) => x.startsWith(`${w}=`)))
          .join('\n')}`,
    )
    .sort();
  /** For each line that makes a record: the fields that are the same whenever it runs. */
  const steady = new Map<number, Map<string, string>>();
  for (const [store, rows] of clean.world.rows)
    for (const r of rows.values())
      if (r.made)
        steady.set(
          r.made.line,
          new Map(
            [...r.fields]
              .filter(
                ([k, v]) =>
                  v !== null && typeof v !== 'object' && !moving.has(`${store}|${r.made!.line}|${k}`),
              )
              .map(([k, v]) => [k, text(v)]),
          ),
        );
  return { ok: clean.ends[0]!.how === 'done', leaves, told: clean.ends[0]!.told, steady };
}

export function rehearse(script: string | Program, s: Scenario, limits: Limits = {}): Rehearsal {
  const program = typeof script === 'string' ? parseDeluge(script) : script;
  const until = Date.now() + (limits.time ?? 20_000);
  const clean = play(program, s, {}, until);
  if (clean.ends[0]!.how !== 'done')
    throw new CannotRehearse(
      Number(/line (\d+)/.exec(clean.ends[0]!.why)?.[1] ?? 1),
      `The script already fails when nothing goes wrong (${clean.ends[0]!.why}). Does the scenario hold the records and values it needs?`,
    );
  const moving = movingParts(clean.world, play(program, s, {}, until, LATER).world);
  const want = factsOf(clean.world, moving);
  const exact = factsOf(clean.world, new Set());

  const plans: Plan[] = [{ again: true }];
  for (let at = 0; at < clean.calls; at++)
    for (const how of ['refused', 'lost', 'unheard', 'stopped'] as const) {
      plans.push({ fault: { at, how }, again: true });
      if (how === 'refused' || how === 'lost') plans.push({ fault: { at, how } });
    }
  if (/searchRecords/.test(program.source)) plans.push({ again: true, lagging: true });
  // Two runs that overlap: every pair of places where one can break into the other.
  for (let a = 0; a <= clean.calls; a++)
    for (let b = 1; b <= clean.calls; b++) plans.push({ overlap: { a, b } });

  const findings = new Map<string, Finding>();
  const found = (problem: Problem, f: Fact, story: string[]) => {
    const key = `${problem}|${f.made.line}|${f.made.what}`;
    const known = findings.get(key);
    if (known) {
      known.cases++;
    } else
      findings.set(key, {
        problem,
        ...f.made,
        cases: 1,
        story,
        ...(problem === 'twice' && f.amount !== undefined ? { amount: f.amount } : {}),
      });
  };

  const most = limits.most ?? 4000;
  let tried = 0;
  let bad = 0;
  const tries: Try[] = [];
  for (const plan of plans) {
    if (tried >= most || Date.now() > until) break;
    tried++;
    const r = play(program, s, plan, until);
    const seen = new Set<string>();
    // One run at the same hour as the clean one has no excuse for any difference.
    const once = !plan.again && !plan.overlap;
    const diffs = once
      ? compare(exact, factsOf(r.world, new Set()))
      : compare(want, factsOf(r.world, moving));
    let hurts = false;
    const report = (problem: Problem, f: Fact) => {
      if (serious({ problem, kind: f.made.kind })) hurts = true;
      const key = `${problem}|${f.made.line}|${f.made.what}`;
      if (!seen.has(key)) found(problem, f, r.story);
      seen.add(key);
    };
    if (!once) for (const d of diffs) report(d.problem, d.fact);
    else {
      // Run once and not again. A gap is a problem only if nobody hears of it.
      const e = r.ends[0]!;
      const quiet = e.how === 'done' && e.told === clean.ends[0]!.told;
      const spoke = diffs.some((d) => d.problem !== 'never' && d.fact.made.kind === 'message');
      for (const d of diffs) {
        if (d.fact.made.kind === 'message') continue;
        if (d.problem === 'never' && quiet && !spoke) report('silent', d.fact);
        if (d.problem === 'different') report('wrong', d.fact);
      }
    }
    if (hurts) bad++;
    tries.push({ plan, bad: hurts });
  }
  return {
    about: s.about ?? '',
    caught: clean.caught,
    calls: clean.calls,
    outside: clean.outside,
    tried,
    skipped: plans.length - tried,
    bad,
    tries,
    findings: [...findings.values()].sort(
      (a, b) => ORDER[a.kind] - ORDER[b.kind] || a.line - b.line || b.cases - a.cases,
    ),
  };
}

/**
 * A message sent twice is a nuisance, and whether a web address minds a repeat
 * only its owner knows. Anything else is worth stopping a release for.
 */
export const serious = (f: Pick<Finding, 'problem' | 'kind'>) =>
  f.kind !== 'message' && !(f.kind === 'web' && f.problem === 'twice');
