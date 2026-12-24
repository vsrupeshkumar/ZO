/** The crash-test lab as one call, and what it found in plain words. */
import { z } from 'zod';
import { guess } from './guess';
import { NotUnderstood } from './parse';
import { CannotRehearse, rehearse, serious, type Finding, type Limits, type Rehearsal } from './rehearse';
import { repair, type Repair } from './repair';
import type { Scenario } from './world';

const fields = z.record(z.string(), z.unknown());
export const scenarioSchema: z.ZodType<Scenario> = z
  .object({
    about: z.string().max(200).optional(),
    given: fields.optional(),
    records: z
      .record(z.string().regex(/^\w+\.\w+$/, 'name records as crm.Deals'), z.array(fields).max(200))
      .optional(),
    variables: z.record(z.string(), z.string()).optional(),
    web: z
      .array(
        z
          .object({
            url: z.string(),
            method: z.string().optional(),
            reply: z.unknown().optional(),
            repeats: z.enum(['safe', 'harmful']).optional(),
          })
          .strict(),
      )
      .max(50)
      .optional(),
    unique: z.record(z.string(), z.array(z.string())).optional(),
  })
  .strict();

export interface LabResult {
  guessed: boolean;
  scenario: Scenario;
  rehearsal: Rehearsal;
  repair: Repair | null;
}

export function runLab(script: string, given?: Scenario, o: Limits & { fix?: boolean } = {}): LabResult {
  try {
    return tested(script, given, o);
  } catch (e) {
    if (e instanceof RangeError) throw new CannotRehearse(1, 'This is nested too deeply for the lab.');
    throw e;
  }
}

function tested(script: string, given: Scenario | undefined, o: Limits & { fix?: boolean }): LabResult {
  const scenario = given ?? guess(script);
  const rehearsal = rehearse(script, scenario, o);
  const fix =
    o.fix !== false && rehearsal.findings.some(serious) ? repair(script, scenario, rehearsal, o) : null;
  return { guessed: !given, scenario, rehearsal, repair: fix };
}

/** Why the lab could not run a script, with the line, or null if this error is something else. */
export const whyNot = (e: unknown): string | null =>
  e instanceof NotUnderstood || e instanceof CannotRehearse ? `Line ${e.line}: ${e.message}` : null;

const money = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 2 });
const start = (s: string) => s[0]!.toUpperCase() + s.slice(1);

export function findingWords(f: Finding): string {
  const what = start(f.what);
  switch (f.problem) {
    case 'twice':
      return `${what}: happens twice${f.amount ? `, ${money(f.amount)} each time` : ''}.${
        f.kind === 'web'
          ? ' The lab cannot know whether that does harm. Say which in the scenario, with "repeats": "safe" or "harmful".'
          : ''
      }`;
    case 'never':
      return `${what}: still missing after the event has run again.`;
    case 'silent':
      return `${what}: left out, and nobody is told.`;
    case 'different':
      return `${what}: ends up different from a clean run.`;
    case 'wrong':
      return `${what}: done with the wrong values, because something before it failed.`;
  }
}

export const verdictWords = (r: Rehearsal): string =>
  r.bad
    ? `${r.bad} of ${r.tried} failures leave records wrong.`
    : `${r.tried} failures tried. None leaves a record wrong.`;

export function labWords(name: string, r: LabResult): string {
  const { rehearsal: h, repair: fix } = r;
  const out = [`${name}: ${verdictWords(h)}`];
  if (h.about)
    out.push(
      r.guessed ? 'No scenario given, so the records were guessed from the script.' : `Scenario: ${h.about}`,
    );
  if (h.caught.length)
    out.push(
      `Careful: with nothing broken, the script still caught an error (${h.caught[0]}). The scenario may not fit it.`,
    );
  if (h.skipped) out.push(`${h.skipped} more failures were not tried: out of time.`);
  for (const f of h.findings) {
    out.push(
      '',
      `  ${serious(f) ? 'PROBLEM' : 'note   '} line ${f.line}. ${findingWords(f)} (${f.cases} of ${h.tried})`,
    );
    if (serious(f)) out.push(...f.story.slice(0, 8).map((s, i) => `    ${i + 1}. ${s}`));
    if (serious(f) && f.story.length > 8) out.push(`    … and ${f.story.length - 8} more steps`);
  }
  if (fix) {
    out.push('', `A safer version was tried against the same kinds of failure: ${verdictWords(fix.after)}`);
    out.push(...fix.changes.map((c) => `  - ${c}`));
    if (fix.setup.length) out.push('Before you use it:', ...fix.setup.map((c) => `  - ${c}`));
    const left = fix.after.findings.filter(serious);
    if (left.length)
      out.push(
        'Still open:',
        ...left.map((f) => `  - line ${f.line}. ${findingWords(f)} First seen: ${f.story[0]}`),
      );
    if (fix.after.skipped)
      out.push(`${fix.after.skipped} failures of the new version were not tried: out of time.`);
  } else if (h.findings.some(serious)) out.push('', 'The lab has no fix it can stand behind for this one.');
  return out.join('\n');
}
