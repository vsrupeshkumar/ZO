/**
 * The deal desk over HTTP: the body of the Catalyst Advanced I/O function, and
 * of the local server. CRM, Cliq and Zia Agents all call the same routes.
 *
 *   GET  /health    no key: is it up
 *   POST /check     rule on a deal or a plan, and keep the ruling
 *   GET  /rulings   the latest rulings
 *   GET  /rules     how the desk reads each rule, and which ones it cannot apply
 *   POST /impact    which past rulings a changed rule would flip; stores nothing
 *
 * Every other route needs the key in `x-desk-key`. With no key configured the
 * desk refuses to answer: an open endpoint would show anyone the rules.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { z } from 'zod';
import { buildPlanEvidence } from '../core/planCheck';
import { TENANT, amendRecord, inForce, type Amendment, type DecisionOnRecord } from '../meko/record';
import { dealSchema } from './deal';
import { ruleAtDesk, type DeskRuling } from './desk';
import { readRule } from './reader';
import type { DeskStore, StoredRuling } from './store';

export interface DeskOptions {
  /** Opened only once the caller's key was right. */
  open: () => DeskStore;
  key: string | undefined;
  now?: () => Date;
}

const MAX_BODY = 32 * 1024;
const LATEST = 200;

class Refused extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const checkBody = z
  .object({
    asker: z.enum(['crm', 'cliq', 'zia-agent', 'person']).default('person'),
    recordId: z
      .string()
      .regex(/^[\w-]{1,64}$/)
      .default(''),
    deal: dealSchema.optional(),
    plan: z.string().trim().min(1).max(2000).optional(),
  })
  .strict()
  .refine((b) => (b.deal === undefined) !== (b.plan === undefined), 'send a deal or a plan, one of them');

const ruleId = z.string().regex(/^[\w.:-]{1,64}$/);
const ruleText = z.string().trim().min(1).max(1000);
const impactBody = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('add'), id: ruleId.default('NEW-RULE'), text: ruleText }).strict(),
  z.object({ kind: z.literal('withdraw'), id: ruleId }).strict(),
  z.object({ kind: z.literal('amend'), id: ruleId, text: ruleText }).strict(),
]);

/** Equal length first, by hashing, so the comparison says nothing about the key. */
const sameKey = (given: string, key: string) => {
  const h = (s: string) => createHash('sha256').update(s).digest();
  return timingSafeEqual(h(given), h(key));
};

async function bodyOf(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    const chunk = Buffer.from(c as Buffer);
    size += chunk.length;
    if (size > MAX_BODY) throw new Refused(413, 'That is too long to check.');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new Refused(400, 'The body is not JSON.');
  }
}

function parsed<T>(schema: z.ZodType<T>, body: unknown): T {
  const r = schema.safeParse(body);
  if (r.success) return r.data;
  const { path, message } = r.error.issues[0]!;
  throw new Refused(400, `${path.length ? `${path.join('.')}: ` : ''}${message}`);
}

/** What a caller gets back: enough to act on and to quote, and nothing about how it is stored. */
const answer = (r: DeskRuling) => ({
  verdict: r.verdict,
  action: r.action,
  message: r.message,
  receipt: r.receipt,
  plan: r.plan,
  asOf: r.asOf,
  conflicts: r.result.conflicts.map((c) => ({
    level: c.level,
    said: c.planQuote,
    ruleId: c.decisionEvidenceId,
    rule: c.decisionQuote,
    reason: c.reason,
  })),
  follows: [...new Set(r.result.followed.map((f) => f.decisionEvidenceId))],
  notCovered: [...new Set([...r.result.unchecked, ...r.result.unread])],
  unapplied: r.unapplied,
  wayThrough: r.way ? { plan: r.way.plan, verdict: r.way.verdict } : null,
});

async function check(store: DeskStore, body: unknown, now: Date) {
  const b = parsed(checkBody, body);
  const ruling = await ruleAtDesk(
    b.deal ? { deal: b.deal } : { plan: b.plan! },
    await store.rules(),
    now,
    b.asker,
  );
  // Notes are kept the way the plan is: hidden characters gone, personal data under a pseudonym.
  const notes = b.deal?.notes
    ? (await buildPlanEvidence(TENANT, b.asker, b.deal.notes, now.toISOString())).evidence.extractedText
    : '';
  await store.save({
    receipt: ruling.receipt,
    recordId: b.recordId,
    asker: b.asker,
    verdict: ruling.verdict,
    message: ruling.message,
    plan: ruling.plan,
    deal: b.deal ? { ...b.deal, notes } : null,
    asOf: ruling.asOf,
  });
  return answer(ruling);
}

/** How the desk reads one rule. `readsAs` is null when the deals it touches go to a person instead. */
const reading = (d: DecisionOnRecord, now: Date) => ({
  id: d.id,
  text: d.text,
  inForce: inForce(d, now.toISOString()),
  readsAs: readRule(d.text)?.text ?? null,
});

/** Every deal's latest ruling, tried under today's rules and under the changed ones. */
async function impact(store: DeskStore, body: unknown, now: Date) {
  const c = parsed(impactBody, body);
  const change: Amendment =
    c.kind === 'add' ? { kind: 'add', decision: { id: c.id, text: c.text, source: 'manual' } } : c;
  const rules = await store.rules();
  let next;
  try {
    next = amendRecord(rules, change, now);
  } catch (e) {
    throw new Refused(400, e instanceof Error ? e.message : 'That change cannot be made.');
  }
  const latest = new Map<string, StoredRuling>();
  for (const r of await store.rulings(LATEST)) {
    const id = r.recordId || r.receipt;
    if (!latest.has(id)) latest.set(id, r);
  }
  const flips = [];
  for (const [id, r] of latest) {
    const ask = r.deal ? { deal: r.deal } : { plan: r.plan };
    const before = await ruleAtDesk(ask, rules, now, r.asker);
    const after = await ruleAtDesk(ask, next, now, r.asker);
    if (before.verdict !== after.verdict || before.action !== after.action)
      flips.push({
        recordId: id,
        from: before.verdict,
        to: after.verdict,
        action: after.action,
        message: after.message,
      });
  }
  return {
    tried: latest.size,
    flips,
    ...(c.kind === 'withdraw' ? {} : { rule: reading({ id: c.id, text: c.text, source: 'manual' }, now) }),
  };
}

export function createDesk(o: DeskOptions) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      });
      res.end(JSON.stringify(body));
    };
    try {
      const path = (req.url ?? '/').split('?')[0]!.replace(/\/+$/, '') || '/';
      const route = `${req.method} ${path}`;
      if (route === 'GET /health') return send(200, { ok: true });
      if (!o.key) throw new Refused(503, 'The desk has no key yet. Set DESK_KEY on the function.');
      const given = req.headers['x-desk-key'];
      if (typeof given !== 'string' || !sameKey(given, o.key))
        throw new Refused(401, 'The desk key is missing or wrong.');
      const now = o.now?.() ?? new Date();
      const store = o.open();
      if (route === 'POST /check') return send(200, await check(store, await bodyOf(req), now));
      if (route === 'POST /impact') return send(200, await impact(store, await bodyOf(req), now));
      if (route === 'GET /rules')
        return send(200, { rules: (await store.rules()).map((d) => reading(d, now)) });
      if (route === 'GET /rulings')
        return send(200, { rulings: (await store.rulings(50)).map(({ deal: _d, ...r }) => r) });
      throw new Refused(404, 'There is nothing here. Try POST /check.');
    } catch (e) {
      if (e instanceof Refused) return send(e.status, { error: e.message });
      console.error('deal desk:', e instanceof Error ? e.message : e);
      send(500, { error: 'The desk could not check this. Nothing was approved.' });
    }
  };
}
