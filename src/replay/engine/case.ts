/** An incident as a file: what came in, what it should have led to, and what went wrong. */
import { z } from 'zod';
import { automationFor, type Automation } from './handlers';
import { expectations, sumUp, trial } from './judge';
import type { Incident } from './model';

const name = z.string().regex(/^[\w.-]{1,64}$/, 'use letters, digits, dots and dashes');
const words = z.string().min(1).max(300);
const values = z.record(name, z.string().max(300).nullable());
const time = z
  .string()
  .regex(
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})$/,
    'write times with their offset, such as 2027-01-13T00:00:03+05:30',
  )
  .refine((s) => !Number.isNaN(Date.parse(s)), 'this is not a time');
const zone = z.string().refine((s) => {
  try {
    new Intl.DateTimeFormat('en', { timeZone: s });
    return true;
  } catch {
    return false;
  }
}, 'this is not a time zone');

export const mappingSchema = z
  .object({
    noun: words,
    nouns: words,
    timeZone: zone,
    scope: z.array(name).max(5),
    identity: z.array(name).min(1).max(5),
    payload: z.array(name).max(20),
    fields: z
      .array(
        z
          .object({
            name,
            label: words,
            use: z.enum(['candidate', 'excluded']),
            why: words.optional(),
            from: z.literal('received day').optional(),
          })
          .strict(),
      )
      .min(1)
      .max(12),
  })
  .strict()
  .refine(
    (m) => new Set(m.fields.map((f) => f.name)).size === m.fields.length,
    'two fields have the same name',
  )
  .refine(
    (m) => [...m.scope, ...m.identity, ...m.payload].every((f) => m.fields.some((x) => x.name === f)),
    'scope, identity and payload must name fields from the list',
  );

export const MOST_DELIVERIES = 200;
export const deliveriesSchema = z
  .array(z.object({ id: name, receivedAt: time, after: name.optional(), fields: values }).strict())
  .min(1)
  .max(MOST_DELIVERIES)
  .refine((l) => new Set(l.map((d) => d.id)).size === l.length, 'two messages have the same id');

const made = z.object({ request: name, fields: values, payload: values }).strict();
const caseSchema = z
  .object({
    format: z.literal('contextcourt-replay-case/1'),
    title: words,
    about: words,
    mapping: mappingSchema,
    /** In the order they are handled. */
    deliveries: deliveriesSchema,
    requests: z.record(name, name),
    expected: z.array(made).min(1),
    /** The key that went wrong, and the one that did not. The scope is always added. */
    wrong: z
      .object({ key: z.array(name).max(12), revision: z.string().max(300), found: z.string().max(300) })
      .strict(),
    right: z.object({ key: z.array(name).min(1).max(12), revision: z.string().max(300) }).strict(),
    assumes: z.array(z.string().max(300)).max(20),
  })
  .strict();
export type ReplayCase = z.infer<typeof caseSchema>;

export const SECRET =
  /(\bBearer\s+\S+|\b(?:sk|pk|ghp|gho|xox[a-z])[-_][\w-]{16,}|\b1000\.[0-9a-f]{32}\.[0-9a-f]{32}\b|-----BEGIN |[\w.+-]+@[\w-]+\.[a-z]{2,})/i;

export class BadCase extends Error {}

export const told = (e: z.ZodError) => {
  const { path, message } = e.issues[0]!;
  return `${path.length ? `${path.join('.')}: ` : ''}${message}`;
};
/** A case is made to be shared, so nothing that looks like a key or an address may be in it. */
const clean = (c: ReplayCase): ReplayCase => {
  if (SECRET.test(JSON.stringify(c)))
    throw new BadCase(
      'This holds something that looks like an e-mail address or a key. Replace it with a made-up code first.',
    );
  return c;
};
const listed = (i: Incident) =>
  expectations(i, i.deliveries).list.map(({ request, fields, payload }) => ({ request, fields, payload }));

export function toCase(i: Incident, wrong: readonly string[], right: readonly string[]): ReplayCase {
  const { doubts } = expectations(i, i.deliveries);
  if (doubts.length) throw new BadCase(`This cannot be a test yet. ${doubts[0]!.text}`);
  const old = automationFor(wrong, i.mapping);
  const now = automationFor(right, i.mapping);
  const before = trial(i, old).outcome;
  if (before.status !== 'wrong')
    throw new BadCase(`"${old.name}" does not go wrong here, so there is nothing to keep a test for.`);
  if (trial(i, now).outcome.status !== 'right')
    throw new BadCase(`"${now.name}" does not get this right either.`);
  const parsed = caseSchema.safeParse({
    format: 'contextcourt-replay-case/1',
    title: i.title,
    about: i.about,
    mapping: i.mapping,
    deliveries: i.deliveries,
    requests: i.requests,
    expected: listed(i),
    wrong: { key: [...wrong], revision: old.revision, found: sumUp(before) },
    right: { key: [...right], revision: now.revision },
    assumes: [
      'Nothing had been handled before the first message.',
      'Messages are handled one at a time, in the order listed.',
      `Days are counted in ${i.mapping.timeZone}.`,
      'The first message for a request is kept. Later ones never write over it.',
    ],
  });
  if (!parsed.success) throw new BadCase(told(parsed.error));
  return clean(parsed.data);
}

const incidentOf = (c: ReplayCase): Incident => ({
  title: c.title,
  about: c.about,
  mapping: c.mapping,
  deliveries: c.deliveries,
  requests: { ...c.requests },
});

/** Reads a case, and works out again everything it claims. */
export function readCase(textOrValue: unknown): { case: ReplayCase; incident: Incident } {
  let value = textOrValue;
  if (typeof value === 'string')
    try {
      value = JSON.parse(value);
    } catch {
      throw new BadCase('This is not JSON.');
    }
  const parsed = caseSchema.safeParse(value);
  if (!parsed.success) throw new BadCase(told(parsed.error));
  const c = clean(parsed.data);
  const incident = incidentOf(c);
  const { doubts } = expectations(incident, incident.deliveries);
  if (doubts.length) throw new BadCase(doubts[0]!.text);
  const sorted = (l: ReplayCase['expected']) =>
    JSON.stringify(
      l
        .map((x) => [x.request, Object.entries(x.fields).sort(), Object.entries(x.payload).sort()])
        .sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1)),
    );
  if (sorted(listed(incident)) !== sorted(c.expected))
    throw new BadCase('What it expects does not follow from its own messages and requests.');
  return { case: c, incident };
}

/** Fails with the old key, passes with the new one, and fails again when the old one is put back. */
export function prove(
  c: ReplayCase,
): { step: string; automation: Automation; passed: boolean; asItShould: boolean; found: string }[] {
  const { incident } = readCase(c);
  const step = (name: string, key: readonly string[], should: boolean) => {
    const automation = automationFor(key, c.mapping);
    const { outcome } = trial(incident, automation);
    const passed = outcome.status === 'right';
    return { step: name, automation, passed, asItShould: passed === should, found: sumUp(outcome) };
  };
  return [
    step('As it was', c.wrong.key, false),
    step('Corrected', c.right.key, true),
    step('Old version put back', c.wrong.key, false),
  ];
}
