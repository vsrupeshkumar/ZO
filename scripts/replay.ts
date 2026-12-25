/**
 * Replay from the command line.
 *
 *   npm run replay:case -- check  <case> [--key order,day | --dg file.dg]   0 right, 1 wrong, 2 cannot be judged
 *   npm run replay:case -- orders <case> [--key … | --dg …]                 the same messages in every order
 *   npm run replay:case -- shrink <case> [--key … | --dg …]                 the fewest messages that still go wrong
 *   npm run replay:case -- export <case> <folder> --wrong order,day --right order,parcel
 *                                                                           a case and a test that runs by itself
 *
 * <case> is a file made by Replay, or the name of a sample such as "warehouse".
 * --dg runs a real Deluge function in the lab's model of CRM. Without either option, a case is run with its corrected key.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { delugeAutomation } from '../src/replay/deluge';
import { prove, readCase, toCase } from '../src/replay/engine/case';
import { everyOrder } from '../src/replay/engine/explore';
import { automationFor, type Automation } from '../src/replay/engine/handlers';
import { CHECKS, sumUp, trial } from '../src/replay/engine/judge';
import type { Incident, Mapping } from '../src/replay/engine/model';
import { reduce } from '../src/replay/engine/reduce';
import { SAMPLES } from '../src/replay/engine/samples';
import { testFile } from '../src/replay/engine/testfile';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    key: { type: 'string' },
    dg: { type: 'string' },
    wrong: { type: 'string' },
    right: { type: 'string' },
  },
});
const [command = '', from = '', out = ''] = positionals;

const fieldsIn = (s: string, m: Mapping) => {
  const l = s
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);
  const known = m.fields.filter((f) => f.use === 'candidate').map((f) => f.name);
  const odd = l.find((f) => !known.includes(f));
  if (odd) throw new Error(`There is no field "${odd}". Choose from: ${known.join(', ')}.`);
  return l;
};
function open(): { incident: Incident; key: string[] } {
  if (Object.hasOwn(SAMPLES, from)) return { incident: SAMPLES[from]!, key: SAMPLES[from]!.mapping.identity };
  if (!from) throw new Error(`Name a case file, or a sample: ${Object.keys(SAMPLES).join(', ')}.`);
  const { incident, case: c } = readCase(readFileSync(resolve(from), 'utf8'));
  return { incident, key: c.right.key };
}
function automation(m: Mapping, key: string[]): Automation {
  if (values.dg) {
    if (m.identity.join() !== 'order,parcel')
      throw new Error('--dg works on cases about orders and parcels.');
    return delugeAutomation(readFileSync(resolve(values.dg), 'utf8'), basename(values.dg));
  }
  const chosen = values.key === undefined ? key : fieldsIn(values.key, m);
  return automationFor(chosen, m);
}
const exitFor = { right: 0, wrong: 1, unverified: 2 } as const;

function main() {
  const { incident, key } = open();
  const m = incident.mapping;
  if (command === 'export') {
    if (!out) throw new Error('Name a folder to write to.');
    const c = toCase(incident, fieldsIn(values.wrong ?? '', m), fieldsIn(values.right ?? '', m));
    for (const s of prove(c)) {
      console.log(`${s.passed ? 'pass' : 'fail'}  ${s.step}: ${s.found}`);
      if (!s.asItShould) throw new Error('That is not how it should go. Nothing was written.');
    }
    mkdirSync(resolve(out), { recursive: true });
    const name = m.noun.replace(/\W+/g, '-');
    writeFileSync(resolve(out, `${name}.case.json`), `${JSON.stringify(c, null, 2)}\n`);
    writeFileSync(resolve(out, `${name}.test.mjs`), testFile(c));
    console.log(`\nWritten. Run it with: node --test ${out.replace(/\/$/, '')}/${name}.test.mjs`);
    return;
  }
  const a = automation(m, key);
  const { outcome } = trial(incident, a);
  if (command === 'check') {
    console.log(`${a.name}: ${sumUp(outcome)}`);
    for (const r of outcome.rows)
      console.log(
        `  ${r.made.length === 1 ? 'ok     ' : r.made.length ? 'REPEAT ' : 'MISSING'}  ${r.name}  asked for by ${r.from.join(', ')}`,
      );
    for (const d of outcome.doubts) console.log(`  ${d.text}`);
    console.log();
    for (const c of Object.values(CHECKS))
      console.log(`  ${c.passes(outcome) ? 'passes' : 'FAILS '}  ${c.name}`);
    process.exitCode = exitFor[outcome.status];
  } else if (command === 'orders') {
    const { runs, every } = everyOrder(incident, a);
    const bad = runs.filter((r) => r.outcome.status === 'wrong');
    for (const r of bad.slice(0, 24))
      console.log(
        `${r.order.join(' ')}  wrong at ${r.wrongAt}${r.causal ? '' : '  (a repeat comes before its original)'}`,
      );
    console.log(
      `\n${a.name}: wrong in ${bad.length} of ${runs.length} orders${every ? '' : ' tried'}. ` +
        `Counting records misses ${bad.filter((r) => CHECKS.count.passes(r.outcome)).length} of those. Worked out here, not in Zoho.`,
    );
    process.exitCode = bad.length ? 1 : 0;
  } else if (command === 'shrink') {
    if (!outcome.failures.length)
      return console.log(`${a.name}: ${sumUp(outcome)} There is nothing to shrink.`);
    for (const f of outcome.failures) {
      const r = reduce(incident, a, [f]);
      if (r)
        console.log(
          `${f.kind} ${'request' in f ? outcome.rows.find((x) => x.request === f.request)?.name : f.name}: ${r.deliveries.join(', ')}  (${r.proof}, ${r.tried} tried)`,
        );
    }
  } else throw new Error('Say what to do: check, orders, shrink or export.');
}
try {
  main();
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 2;
}
