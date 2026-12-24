/**
 * Writes a safer version of a script, and offers it only if the lab can show that it is.
 *
 * Three changes, each the kind a careful developer makes by hand. Each one is
 * kept only if the clean run still leaves exactly the same and the whole set of
 * failures goes better than before. What stays broken is still reported.
 */
import { parseDeluge, walk, type Expr, type Program, type Stmt } from './parse';
import { rehearse, result, serious, type Limits, type Rehearsal } from './rehearse';
import { pathOf, taskName } from './run';
import { text, toValue } from './value';
import type { Scenario } from './world';

export const ONCE = 'Once_Key';
interface Edit {
  start: number;
  end: number;
  text: string;
  why: string;
  unique?: string;
  relies?: string;
}
export interface Repair {
  script: string;
  changes: string[];
  /** To be done in Zoho before the new script works. */
  setup: string[];
  scenario: Scenario;
  before: Rehearsal;
  after: Rehearsal;
}

const callOf = (s: Stmt): (Expr & { t: 'call' }) | null =>
  (s.t === 'do' || s.t === 'info' || (s.t === 'set' && s.op === '=' && s.to.t === 'name')) && s.e.t === 'call'
    ? s.e
    : null;

function editsFor(program: Program, s: Scenario): Edit[] {
  const src = program.source;
  const cut = (e: { start: number; end: number }) => src.slice(e.start, e.end);
  const used = new Set(src.match(/\w+/g));
  const fresh = (base: string) => {
    let n = 1;
    while (used.has(`${base}_${n}`)) n++;
    used.add(`${base}_${n}`);
    return `${base}_${n}`;
  };
  const { steady } = result(src, s, []);
  // What the event is about: the function's first argument, or an id Zoho hands over, such as input.leadId.
  const handed = Object.entries(s.given ?? {}).flatMap(([of, v]) =>
    v && typeof v === 'object'
      ? Object.entries(v).map(([k, id]) => [`${of}.${k}`, id] as const)
      : [[of, v] as const],
  );
  const first = program.main.params[0];
  const [param, id] =
    first !== undefined
      ? [first, s.given?.[first]]
      : (handed.find(([k]) => /id$/i.test(k) && src.includes(k)) ?? []);
  const event = id === undefined ? undefined : text(toValue(id));
  const inLoop = new Set<Stmt | Expr>();
  for (const n of walk(program.main.body))
    if (n.t === 'each' || n.t === 'while') for (const m of walk(n.body)) inLoop.add(m);

  const out: Edit[] = [];
  for (const n of walk(program.main.body)) {
    const call = 'line' in n ? callOf(n as Stmt) : null;
    if (!call) continue;
    const task = taskName(pathOf(call.fn) ?? '');
    const pad = /[ \t]*$/.exec(src.slice(0, n.start))![0];
    const lines = (...l: string[]) => l.join(`\n${pad}`);
    const kept = n.t === 'set' && n.to.t === 'name' ? n.to.name : null;
    const at = { start: n.start, end: n.end };
    const module = call.args[0]?.t === 'lit' ? String(call.args[0].v) : '';
    if (!/^\w+$/.test(module)) continue;
    /** The map of fields by name, so a field can be put in it. */
    const fields = (i: number) => {
      const e = call.args[i];
      if (!e) return null;
      if (e.t === 'name') return { name: e.name, first: [] as string[] };
      const name = fresh('fields');
      return { name, first: [`${name} = ${cut(e)};`] };
    };

    if (task === 'zoho.crm.getRecordById' && kept)
      out.push({
        ...at,
        text: lines(
          cut(n),
          `if(${kept}.get("id") == null)`,
          '{',
          `\tthrow "Could not read ${module}: " + ${kept};`,
          '}',
        ),
        why: `Line ${n.line}: stop, and say so, if CRM cannot give the record. Before, the script carried on with nothing.`,
      });

    if (task === 'zoho.crm.updateRecord') {
      const saved = kept ?? fresh('saved');
      out.push({
        ...at,
        text: lines(
          `${saved} = ${cut(call)};`,
          `if(${saved}.get("id") == null)`,
          '{',
          `\tthrow "Could not update ${module}: " + ${saved};`,
          '}',
        ),
        why: `Line ${n.line}: stop, and say so, if the update is refused. Before, nobody heard of it.`,
      });
    }

    if (task === 'zoho.crm.createRecord') {
      const f = fields(1);
      const same = steady.get(call.line);
      if (!f || !same) continue;
      // The key names the event and the record: which deal, and which of its tasks.
      const parts = [...same.keys()]
        .filter((k) => /^\w+$/.test(k) && k !== ONCE)
        .map((k) => `${f.name}.get("${k}")`);
      if (event && param && ![...same.values()].includes(event)) parts.unshift(param);
      if (!event && !parts.length) continue;
      const saved = kept ?? fresh('saved');
      out.push({
        ...at,
        text: lines(
          ...f.first,
          `${f.name}.put("${ONCE}",zoho.encryption.md5(${[`"${module}"`, ...parts].join(' + "|" + ')}));`,
          `${saved} = ${cut(call).replace(cut(call.args[1]!), () => f.name)};`,
          `if(${saved}.get("id") == null && ${saved}.get("code") != "DUPLICATE_DATA")`,
          '{',
          `\tthrow "Could not create ${module}: " + ${saved};`,
          '}',
        ),
        why: `Line ${n.line}: give the record a key made from the event, in a field CRM keeps unique. A second attempt is then turned away by CRM itself, also when two runs overlap.`,
        unique: `crm.${module}`,
      });
    }

    if (task === 'zoho.books.createRecord' && kept && event && param && !inLoop.has(n)) {
      const f = fields(2);
      if (!f) continue;
      const one = module.toLowerCase().replace(/ies$/, 'y').replace(/s$/, '');
      const found = fresh('found');
      const org = cut(call.args[1]!);
      const link = call.args[3] ? `,${cut(call.args[3])}` : '';
      const ref = `"${(program.main.name.split('.').pop() || 'run').slice(0, 30)}-" + ${param}`;
      out.push({
        ...at,
        text: lines(
          ...f.first,
          `${f.name}.put("reference_number",${ref});`,
          `${found} = zoho.books.getRecords("${module}",${org},{"reference_number":${ref}}${link});`,
          `if(${found}.get("code") != 0)`,
          '{',
          `\tthrow "Could not ask Books what is there: " + ${found};`,
          '}',
          `if(${found}.get("${module.toLowerCase()}").size() > 0)`,
          '{',
          `\t${kept} = {"code":0,"${one}":${found}.get("${module.toLowerCase()}").get(0)};`,
          '}',
          'else',
          '{',
          `\t${kept} = ${cut(call).replace(cut(call.args[2]!), () => f.name)};`,
          `\tif(${kept}.get("code") != 0)`,
          '\t{',
          `\t\tthrow "Could not create the ${one}: " + ${kept};`,
          '\t}',
          '}',
        ),
        why: `Line ${n.line}: look in Books for this event's ${one} by its reference number before making one.`,
        relies:
          'Check in your Books that a new record shows up in a search by reference number at once. The lab assumes that it does.',
      });
    }
  }
  return out;
}

const applied = (src: string, edits: Edit[]) =>
  [...edits]
    .sort((a, b) => b.start - a.start)
    .reduce((s, e) => s.slice(0, e.start) + e.text + s.slice(e.end), src);
const harm = (r: Rehearsal) =>
  r.findings.filter(serious).reduce((n, f) => n + f.cases, 0) / Math.max(1, r.tried);
const kinds = (r: Rehearsal) => new Set(r.findings.filter(serious).map((f) => `${f.problem}|${f.what}`));

/** A better script with its proof, or null when the lab has none to offer. */
export function repair(script: string, s: Scenario, before: Rehearsal, limits: Limits = {}): Repair | null {
  const until = Date.now() + (limits.time ?? 20_000);
  const added = [ONCE, 'reference_number'];
  const clean = result(script, s, added);
  const scenarioWith = (edits: Edit[]): Scenario => {
    const unique = { ...s.unique };
    for (const e of edits) if (e.unique) unique[e.unique] = [...new Set([...(unique[e.unique] ?? []), ONCE])];
    return { ...s, unique };
  };
  let keep: Edit[] = [];
  let best = before;
  for (const e of editsFor(parseDeluge(script), s)) {
    if (Date.now() > until) break;
    const edits = [...keep, e];
    const text = applied(script, edits);
    const scenario = scenarioWith(edits);
    try {
      const now = result(text, scenario, added);
      if (!now.ok || now.told !== clean.told || now.leaves.join('\n\n') !== clean.leaves.join('\n\n'))
        continue;
      const r = rehearse(text, scenario, { ...limits, time: Math.max(1, until - Date.now()) });
      // Fewer failures tried would look like fewer found.
      if (r.skipped > best.skipped) continue;
      const known = kinds(best);
      if (harm(r) >= harm(best) || [...kinds(r)].some((k) => !known.has(k))) continue;
      keep = edits;
      best = r;
    } catch {
      // A change the lab cannot run is a change it cannot vouch for.
    }
  }
  if (!keep.length) return null;
  return {
    script: applied(script, keep),
    changes: keep.map((e) => e.why),
    setup: [
      ...new Set(
        keep.flatMap((e) =>
          e.unique
            ? [
                `In CRM, add a single-line field ${ONCE} to ${e.unique.slice(4)} and tick "Do not allow duplicate values".`,
              ]
            : e.relies
              ? [e.relies]
              : [],
        ),
      ),
    ],
    scenario: scenarioWith(keep),
    before,
    after: best,
  };
}
