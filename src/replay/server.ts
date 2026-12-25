/**
 * Replay over HTTP: the body of the Catalyst function that a Deluge script sends a finished run to.
 *
 *   GET  /health       no key: is it up
 *   POST /run          hold what CRM made against what was asked for, and keep the run
 *   GET  /run?id=…     one kept run, to open on the Replay page
 *
 * It only reads what it is sent. It never calls CRM, and makes no records there.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { z } from 'zod';
import { BadCase } from './engine/case';
import { judgeRun, readRun, type CrmRun } from './engine/crmRun';
import { keysThatFit } from './engine/infer';
import { inWords } from './engine/learn';
import { dispatches } from './engine/samples';
import type { CatalystApp } from '../zoho/store';

export interface RunStore {
  save(run: string, json: string, at: string): Promise<void>;
  /** The latest reading of that run. */
  find(run: string): Promise<string | null>;
}
export class MemoryRuns implements RunStore {
  private kept = new Map<string, string>();
  save = async (run: string, json: string) => void this.kept.set(run, json);
  find = async (run: string) => this.kept.get(run) ?? null;
}
export const RUNS_TABLE = 'ReplayRuns';
/** What one text column of the Data Store holds. */
export const MOST_STORED = 10_000;
export class CatalystRuns implements RunStore {
  constructor(private readonly app: CatalystApp) {}
  save = async (run: string, json: string, at: string) =>
    void (await this.app
      .datastore()
      .table(RUNS_TABLE)
      .insertRow({ Run_ID: run, Run_JSON: json, Read_At: at }));
  find = async (run: string) => {
    let nextToken: string | undefined;
    let best: { at: string; json: string } | null = null;
    do {
      const page = await this.app
        .datastore()
        .table(RUNS_TABLE)
        .getPagedRows({ maxRows: 200, ...(nextToken ? { nextToken } : {}) });
      for (const r of page.data)
        if (r.Run_ID === run && (!best || String(r.Read_At) > best.at))
          best = { at: String(r.Read_At), json: String(r.Run_JSON) };
      nextToken = page.more_records ? page.next_token : undefined;
    } while (nextToken);
    return best?.json ?? null;
  };
}

const text = z.preprocess(
  (v) => (v === undefined || v === '' ? null : typeof v === 'number' ? String(v) : v),
  z.string().max(300).nullable(),
);
const shared = {
  Account_Code: text,
  Order_Code: text,
  Parcel_No: text,
  Service_Level: text,
  Dispatch_Key: text,
};
/** Rows as CRM gives them. Other fields are dropped here and never kept. */
const body = z.object({
  run: z.string().regex(/^[\w.-]{1,64}$/, 'use letters, digits, dots and dashes'),
  complete: z.preprocess((v) => v === true || v === 'true', z.boolean()),
  messages: z
    .array(
      z.object({
        ...shared,
        Message_ID: z.string(),
        Received_At: z.string(),
        Repeats: text,
        Request_Code: text,
        Handled: z.preprocess((v) => v === true || v === 'true', z.boolean()),
      }),
    )
    .min(1, 'no message has this run id')
    .max(200),
  dispatches: z.array(z.object({ ...shared, Source_Message: text })).max(400),
});

type Shared = { [K in keyof typeof shared]: string | null };
const fieldsOf = (r: Shared) => ({
  account: r.Account_Code,
  order: r.Order_Code,
  parcel: r.Parcel_No,
  service: r.Service_Level,
});

export function runFromRows(rows: unknown, readAt: string): CrmRun {
  const got = body.safeParse(rows);
  if (!got.success) {
    const { path, message } = got.error.issues[0]!;
    throw new BadCase(`${path.join('.')}: ${message}`);
  }
  const { run, complete, messages, dispatches: made } = got.data;
  const keys = new Set(made.map((d) => d.Dispatch_Key));
  return readRun({
    format: 'contextcourt-replay-run/1',
    run,
    readAt,
    complete,
    title: `Run ${run}`,
    about: 'Read back from Zoho CRM.',
    mapping: dispatches,
    deliveries: messages.map((r) => ({
      id: r.Message_ID,
      receivedAt: r.Received_At,
      ...(r.Repeats ? { after: r.Repeats } : {}),
      fields: fieldsOf(r),
    })),
    requests: Object.fromEntries(messages.map((r) => [r.Message_ID, r.Request_Code])),
    made: made.map((d) => ({ from: d.Source_Message, key: d.Dispatch_Key, fields: fieldsOf(d) })),
    waiting: messages.filter((r) => !r.Handled || !keys.has(r.Dispatch_Key)).map((r) => r.Message_ID),
  }).run;
}

const sameKey = (given: string, key: string) => {
  const h = (s: string) => createHash('sha256').update(s).digest();
  return timingSafeEqual(h(given), h(key));
};

const MAX_BODY = 256 * 1024;
async function bodyOf(req: IncomingMessage): Promise<unknown> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of req as AsyncIterable<Buffer>) {
    if ((size += part.length) > MAX_BODY) throw new BadCase('This run is too large to send.');
    parts.push(Buffer.from(part));
  }
  try {
    return JSON.parse(Buffer.concat(parts).toString('utf8'));
  } catch {
    throw new BadCase('Send JSON.');
  }
}

export interface ReplayOptions {
  open: () => RunStore;
  key: string | undefined;
  now?: () => Date;
}
export function createReplay({ open, key, now = () => new Date() }: ReplayOptions) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const answer = (status: number, value: unknown) => {
      res.writeHead(status, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      });
      res.end(JSON.stringify(value));
    };
    try {
      const url = new URL(req.url ?? '/', 'http://replay');
      const path = url.pathname.replace(/\/+$/, '');
      if (req.method === 'GET' && path === '/health') return answer(200, { ok: true });
      if (!key) return answer(503, { error: 'Set REPLAY_KEY on the function first.' });
      if (!sameKey(String(req.headers['x-replay-key'] ?? ''), key))
        return answer(401, { error: 'The x-replay-key header is missing or wrong.' });

      if (req.method === 'GET' && path === '/run') {
        const found = await open().find(url.searchParams.get('id') ?? '');
        return found
          ? answer(200, JSON.parse(found))
          : answer(404, { error: 'No run with this id is kept.' });
      }
      if (req.method === 'POST' && path === '/run') {
        const run = runFromRows(await bodyOf(req), now().toISOString());
        const read = readRun(run);
        const { status, message, outcome } = judgeRun(read);
        const fits = status === 'incomplete' ? [] : keysThatFit(run.deliveries, run.made, run.mapping);
        const json = JSON.stringify(run);
        const kept = json.length <= MOST_STORED;
        if (kept) await open().save(run.run, json, run.readAt);
        return answer(200, {
          run: run.run,
          status,
          message,
          rows: outcome.rows.map((r) => ({
            name: r.name,
            made: r.made.length,
            from: r.made.map((e) => e.from),
          })),
          /** The key that would have made exactly these records, if there is one. */
          keyInUse: fits[0] ? (fits[0].length ? inWords(fits[0], run.mapping) : 'message') : null,
          /** How many larger keys these few messages cannot tell apart from it. */
          otherKeys: Math.max(0, fits.length - 1),
          kept,
        });
      }
      return answer(404, { error: 'No such route.' });
    } catch (e) {
      if (e instanceof BadCase) return answer(400, { error: e.message });
      console.error('Replay failed:', e instanceof Error ? e.message : 'unknown error');
      return answer(500, { error: 'Replay failed. Nothing was judged.' });
    }
  };
}
