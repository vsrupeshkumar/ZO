/** A run that happened: what came in and what CRM holds afterwards. It is never mixed up with one worked out here. */
import { z } from 'zod';
import { BadCase, SECRET, deliveriesSchema, mappingSchema, told } from './case';
import type { Automation, Effect } from './handlers';
import { trial, sumUp, type Outcome } from './judge';
import type { Incident } from './model';

const short = z.string().max(300);
export const runSchema = z
  .object({
    format: z.literal('contextcourt-replay-run/1'),
    run: z.string().regex(/^[\w.-]{1,64}$/),
    readAt: z.iso.datetime({ offset: true }),
    /** False when a page of records could not be read. */
    complete: z.boolean(),
    title: short,
    about: short,
    mapping: mappingSchema,
    deliveries: deliveriesSchema,
    requests: z.record(short, short.nullable()),
    made: z
      .array(
        z
          .object({
            from: short.nullable(),
            key: short.nullable(),
            fields: z.record(short, short.nullable()),
          })
          .strict(),
      )
      .max(400),
    /** Messages the automation has not marked as handled, or whose record cannot be found yet. */
    waiting: z.array(short).max(200),
  })
  .strict();
export type CrmRun = z.infer<typeof runSchema>;

export function readRun(value: unknown): { run: CrmRun; incident: Incident } {
  const parsed = runSchema.safeParse(value);
  if (!parsed.success) throw new BadCase(told(parsed.error));
  const run = parsed.data;
  if (SECRET.test(JSON.stringify(run)))
    throw new BadCase(
      'This holds something that looks like an e-mail address or a key. Use made-up codes in a test run.',
    );
  const { title, about, mapping, deliveries, requests } = run;
  return { run, incident: { title, about, mapping, deliveries, requests } };
}

/** Gives back what was read, for the messages it was read for. It cannot say what other messages would have done. */
export const recorded = (effects: readonly Effect[]): Automation => ({
  name: 'As recorded in CRM',
  revision: 'recorded/1',
  run: () => ({ effects: [...effects], skipped: [], held: [] }),
});

export type RunStatus = Outcome['status'] | 'incomplete';
export function judgeRun({ run, incident }: { run: CrmRun; incident: Incident }): {
  status: RunStatus;
  message: string;
  outcome: Outcome;
} {
  const { outcome } = trial(incident, recorded(run.made));
  if (!run.complete)
    return {
      status: 'incomplete',
      message: 'Not every record could be read, so nothing can be said yet.',
      outcome,
    };
  if (run.waiting.length)
    return {
      status: 'incomplete',
      message: `Still waiting for ${run.waiting.join(', ')}. Read the run again in a moment.`,
      outcome,
    };
  return { status: outcome.status, message: sumUp(outcome), outcome };
}
