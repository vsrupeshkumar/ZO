/**
 * The deal desk over HTTP: the body of the Catalyst Advanced I/O function, and
 * of the local server. CRM, Cliq and Zia Agents all call the same routes.
 *
 *   GET  /health    no key: is it up
 *   GET  /lab       no key: the page to paste a Deluge function into
 *   POST /check     rule on a deal or a plan, and keep the ruling
 *   GET  /rulings   the latest rulings
 *   GET  /rules     how the desk reads each rule, and which ones it cannot apply
 *   POST /impact    which past rulings and open promises a changed rule would break; stores nothing
 *   POST /rules     make that change; needs the policy owner's key as well
 *   POST /approve   one person's approval, tied to the exact terms they saw
 *   POST /promise   what the website bot may tell a customer, kept so the deal can be held to it
 *   POST /sweep     which deals and promises no longer fit today's rules; stores nothing
 *   POST /rehearse  crash-test a Deluge script before it goes live; runs it in a model of Zoho, touches nothing
 *
 * Every other route needs the key in `x-desk-key`. With no key configured the
 * desk refuses to answer: an open endpoint would show anyone the rules.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { z } from 'zod';
import { buildPlanEvidence } from '../core/planCheck';
import { TENANT, amendRecord, inForce, type Amendment, type DecisionOnRecord } from '../meko/record';
import { dealSchema, type Deal } from './deal';
import { ruleAtDesk, type DeskRuling } from './desk';
import { findingWords, runLab, scenarioSchema, verdictWords, whyNot } from './lab/lab';
import { LAB_CSP, LAB_PAGE } from './lab/page';
import { serious } from './lab/rehearse';
import { labHtml } from './lab/report';
import { readRule } from './reader';
import {
  PROMISE_DAYS,
  askedFor,
  dealKey,
  inWords,
  offerFrom,
  personKey,
  promiseId,
  sealOf,
  shortOf,
  toCustomer,
  withinOffer,
} from './promise';
import type { Approver, DeskStore, Promised, StoredRuling } from './store';

export interface DeskOptions {
  /** Opened only once the caller's key was right. */
  open: () => DeskStore;
  key: string | undefined;
  /** Lets the policy owner change rules. Without it nobody can, over HTTP. */
  ownerKey?: string | undefined;
  /** The most the website bot may promise, such as "10% off, net 30". Without it, it promises nothing. */
  offers?: string | undefined;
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
    /** The deal's name. An approval is tied to it, since a new deal has no record id yet. */
    name: z.preprocess((v) => v ?? '', z.string().max(300)).default(''),
    /** Who is saving it, so they cannot approve it themselves. */
    owner: z.preprocess((v) => v ?? '', z.string().max(320)).default(''),
    /** Promise ids the customer holds: "pr_…". */
    promises: z.preprocess(
      (v) => (typeof v === 'string' ? v.split(/[;,\s]+/).filter(Boolean) : (v ?? [])),
      z.array(z.string().max(40)).max(10).default([]),
    ),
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

const approveBody = z.object({ seal: z.string().regex(/^sl_[0-9a-f]{24}$/), by: z.email() }).strict();
const promiseBody = z
  .object({ conversation: z.string().trim().min(1).max(100), text: z.string().trim().min(1).max(2000) })
  .strict();
const changeBody = z.object({ change: impactBody, seen: z.number().int().min(0) }).strict();

const rehearseBody = z
  .object({
    script: z.string().min(1).max(30_000),
    scenario: scenarioSchema.optional(),
    page: z.boolean().default(false),
  })
  .strict();
/** The function has 30 seconds in all, and finding and fixing each take a turn. */
const LAB_TIME = 6_000;

/** For a person, or an agent that writes Deluge: is this safe to put live, and if not, what is. */
function crashTest(body: unknown) {
  const { script, scenario, page } = parsed(rehearseBody, body);
  try {
    const result = runLab(script, scenario, { most: 1500, time: LAB_TIME });
    const { rehearsal: r, repair, guessed } = result;
    return {
      // A guessed scenario, or a test cut short, is no reason to say yes.
      action: r.bad ? 'block' : r.skipped || guessed || r.caught.length ? 'ask' : 'allow',
      message: verdictWords(r),
      guessed,
      caught: r.caught,
      tried: r.tried,
      skipped: r.skipped,
      bad: r.bad,
      findings: r.findings.map((f) => ({ ...f, serious: serious(f), message: findingWords(f) })),
      fix: repair && {
        script: repair.script,
        changes: repair.changes,
        setup: repair.setup,
        tried: repair.after.tried,
        skipped: repair.after.skipped,
        bad: repair.after.bad,
        stillOpen: repair.after.findings.filter(serious).map(findingWords),
      },
      ...(page ? { page: labHtml('Your function', script, result) } : {}),
    };
  } catch (e) {
    const why = whyNot(e);
    if (why) throw new Refused(422, `Not tested. ${why}`);
    throw e;
  }
}

const EVERY = Number.MAX_SAFE_INTEGER;
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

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

/**
 * The approvals that count. A role with a listed approver cannot be typed onto
 * the deal: it counts only when that person approved these exact terms.
 */
async function approvalsFor(
  store: DeskStore,
  deal: Deal,
  name: string,
  recordId: string,
  people: Approver[],
): Promise<{ deal: Deal; notes: string[] }> {
  const seal = sealOf(deal, name);
  const listed = (role: string) => people.some((p) => same(p.role, role));
  const typed = deal.approvals.filter(listed);
  const all = people.length ? await store.approvals() : [];
  let mine = all.filter((a) => a.seal === seal && listed(a.role));
  const notes: string[] = [];
  if (mine.length) {
    // One approval, one deal: a copy with the same name and terms asks again.
    const other = (await store.rulings(EVERY)).some(
      (r) => r.seal === seal && r.recordId && r.recordId !== recordId && r.action !== 'block',
    );
    if (other) {
      mine = [];
      notes.push('The approval for these terms was already used on another deal.');
    }
  }
  const roles = [...new Set(mine.map((a) => a.role))];
  const missing = typed.filter((t) => !roles.some((r) => same(r, t)));
  if (missing.length)
    notes.push(
      `Writing “${missing.join(', ')}” on the deal is not an approval. That person has to approve it.`,
    );
  const key = dealKey(name);
  if (key && !mine.length)
    for (const a of all.filter((x) => x.dealKey === key && x.seal !== seal).slice(-1))
      notes.push(`The ${a.role} approved other terms (${a.terms}). That does not cover this change.`);
  return { deal: { ...deal, approvals: [...deal.approvals.filter((r) => !listed(r)), ...roles] }, notes };
}

/** Listed roles whose approval would answer a rule this deal breaks. Nobody can approve a ban. */
async function whoCanApprove(
  deal: Deal,
  before: DeskRuling,
  rules: DecisionOnRecord[],
  roles: string[],
  now: Date,
  asker: string,
): Promise<string[]> {
  const out: string[] = [];
  for (const role of new Set(roles.map((r) => r.trim().toLowerCase()))) {
    const tried = { deal: { ...deal, approvals: [...deal.approvals, role] } };
    const after = await ruleAtDesk(tried, rules, now, asker);
    if (after.result.conflicts.length < before.result.conflicts.length) out.push(role);
  }
  return out;
}

/** What the customer holds against this deal. Only ever makes the answer stricter. Give the rules when it is stopped. */
async function heldTo(
  store: DeskStore,
  ids: string[],
  deal: Deal,
  rules: DecisionOnRecord[] | null,
  now: Date,
) {
  if (!ids.length) return [];
  const all = await store.promises();
  const notes: string[] = [];
  for (const id of new Set(ids)) {
    const p = all.find((x) => x.id === id);
    if (!p) {
      notes.push(`There is no promise ${id} on record.`);
      continue;
    }
    if (p.until < now.toISOString()) continue;
    const short = shortOf(p.deal, deal);
    if (short.length) notes.push(`The customer holds promise ${id}: ${short.join('; ')}.`);
    else if (rules && (await brokenBy([p], rules, now)).length)
      notes.push(
        `The customer was promised ${toCustomer(p.deal)} on ${p.asOf.slice(0, 10)} (${id}), before the rules forbade it.`,
      );
  }
  return notes;
}

async function check(store: DeskStore, body: unknown, now: Date) {
  const b = parsed(checkBody, body);
  const rules = await store.rules();
  const people = b.deal ? await store.approvers() : [];
  const seen = b.deal ? await approvalsFor(store, b.deal, b.name, b.recordId, people) : null;
  const ruling = await ruleAtDesk(seen ? { deal: seen.deal } : { plan: b.plan! }, rules, now, b.asker);
  const blocked = ruling.action === 'block';
  const seal = b.deal ? sealOf(b.deal, b.name) : '';
  const held = seen ? await heldTo(store, b.promises, seen.deal, blocked ? rules : null, now) : [];
  if (held.length && !blocked) ruling.action = 'ask';
  const more = [...(ruling.action === 'allow' ? [] : (seen?.notes ?? [])), ...held];
  if (held.length && !blocked)
    ruling.message = ['A person decides.', ...more, ruling.message.replace(/^A person decides\. /, '')].join(
      ' ',
    );
  else if (more.length) ruling.message = [ruling.message, ...more].join(' ');

  const canApprove =
    blocked && seen
      ? await whoCanApprove(
          seen.deal,
          ruling,
          rules,
          people.map((p) => p.role),
          now,
          b.asker,
        )
      : [];
  const askedBefore =
    canApprove.length > 0 &&
    (await store.rulings(EVERY)).some((r) => r.seal === seal && r.action === 'block');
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
    deal: seen ? { ...seen.deal, notes } : null,
    action: ruling.action,
    seal,
    dealKey: dealKey(b.name),
    owner: b.owner ? personKey(b.owner) : '',
    asOf: ruling.asOf,
  });
  return { ...answer(ruling), seal, canApprove, askedBefore };
}

/** One person's yes to the exact terms behind a seal. */
async function approve(store: DeskStore, body: unknown, now: Date) {
  const b = parsed(approveBody, body);
  const roles = (await store.approvers()).filter((p) => same(p.email, b.by)).map((p) => p.role.trim());
  if (!roles.length) throw new Refused(403, 'You are not listed as an approver.');
  const asked = (await store.rulings(EVERY)).filter((r) => r.seal === b.seal && r.deal);
  const last = asked[0];
  if (!last?.deal) throw new Refused(404, 'Nobody asked about these terms.');
  if (asked.some((r) => r.owner === personKey(b.by)))
    throw new Refused(403, 'You saved this deal, so somebody else has to approve it.');
  const given = (await store.approvals()).filter((a) => a.seal === b.seal);
  const deal = {
    ...last.deal,
    approvals: [...new Set([...last.deal.approvals, ...given.map((a) => a.role)])],
  };
  const terms = inWords(deal);
  const rules = await store.rules();
  const before = await ruleAtDesk({ deal }, rules, now, last.asker);
  const fresh = roles.filter((r) => !deal.approvals.some((a) => same(a, r)));
  if (!fresh.length) return { approved: [], terms, message: `You already approved this: ${terms}.` };
  const useful = await whoCanApprove(deal, before, rules, fresh, now, last.asker);
  if (!useful.length) throw new Refused(409, `Your approval does not change this. ${before.message}`);
  for (const role of useful)
    await store.approve({
      seal: b.seal,
      dealKey: last.dealKey,
      role,
      by: b.by,
      terms,
      asOf: now.toISOString(),
    });
  const after = await ruleAtDesk(
    { deal: { ...deal, approvals: [...deal.approvals, ...useful] } },
    rules,
    now,
    last.asker,
  );
  return {
    approved: useful,
    terms,
    message:
      after.action === 'block'
        ? `Approved as ${useful.join(' and ')}, for ${terms}. The deal is still stopped. ${after.message}`
        : `Approved as ${useful.join(' and ')}, for ${terms} and nothing else. The deal can be saved now.`,
  };
}

/** What the bot may say. It never quotes a rule or a limit to a customer. */
async function promise(store: DeskStore, body: unknown, now: Date, offer: Deal | null) {
  const b = parsed(promiseBody, body);
  const person = {
    action: 'handoff' as const,
    say: 'I cannot agree to that myself. I will pass you to a colleague.',
    promise: null,
  };
  const deal = askedFor(b.text);
  if (!deal || !offer || !withinOffer(deal, offer)) return person;
  // The offer is a setting somebody made once. The rules of today still decide.
  const r = await ruleAtDesk({ deal }, await store.rules(), now, 'salesiq');
  if (r.action !== 'allow') return person;
  const id = promiseId(b.conversation, deal);
  let kept = (await store.promises()).find((p) => p.id === id);
  if (!kept || kept.until < now.toISOString()) {
    if (kept) return person;
    const until = new Date(now.getTime() + PROMISE_DAYS * 86_400_000).toISOString();
    kept = { id, deal, receipt: r.receipt, asOf: r.asOf, until };
    await store.promise(kept);
  }
  return {
    action: 'promise' as const,
    say: `Yes, you can have ${toCustomer(deal)}. Your reference is ${id}, good until ${kept.until.slice(0, 10)}.`,
    promise: id,
  };
}

const openPromises = async (store: DeskStore, now: Date) =>
  (await store.promises()).filter((p) => p.until >= now.toISOString());

/** Promises the rules no longer allow. The customer still holds them. */
async function brokenBy(promises: Promised[], rules: DecisionOnRecord[], now: Date) {
  const out = [];
  for (const p of promises) {
    const r = await ruleAtDesk({ deal: p.deal }, rules, now, 'salesiq');
    if (r.action !== 'allow')
      out.push({ id: p.id, promised: toCustomer(p.deal), until: p.until.slice(0, 10), message: r.message });
  }
  return out;
}

/** The latest ruling for each deal. */
async function latestOf(store: DeskStore) {
  const latest = new Map<string, StoredRuling>();
  for (const r of await store.rulings(LATEST)) {
    const id = r.recordId || r.receipt;
    if (!latest.has(id)) latest.set(id, r);
  }
  return latest;
}

/** Deals that went through and that today's rules would stop. Rules start and end on their own dates. */
async function sweep(store: DeskStore, now: Date) {
  const rules = await store.rules();
  const latest = await latestOf(store);
  const RANK = { allow: 0, ask: 1, block: 2 };
  const deals = [];
  let tried = 0;
  for (const [recordId, r] of latest) {
    if (!r.recordId || !r.deal || r.action === 'block') continue;
    tried++;
    const today = await ruleAtDesk({ deal: r.deal }, rules, now, r.asker);
    if (RANK[today.action] > RANK[r.action])
      deals.push({ recordId, was: r.action, now: today.action, message: today.message });
  }
  const open = await openPromises(store, now);
  return { tried, deals, openPromises: open.length, promises: await brokenBy(open, rules, now) };
}

/** How the desk reads one rule. `readsAs` is null when the deals it touches go to a person instead. */
const reading = (d: DecisionOnRecord, now: Date) => ({
  id: d.id,
  text: d.text,
  inForce: inForce(d, now.toISOString()),
  readsAs: readRule(d.text)?.text ?? null,
});

/** Every deal's latest ruling, tried under today's rules and under the changed ones. */
async function impact(store: DeskStore, c: z.output<typeof impactBody>, now: Date) {
  const from = now.toISOString().slice(0, 10);
  const change: Amendment =
    c.kind === 'add' ? { kind: 'add', decision: { id: c.id, text: c.text, source: 'manual', from } } : c;
  const rules = await store.rules();
  let next;
  try {
    next = amendRecord(rules, change, now);
  } catch (e) {
    throw new Refused(400, e instanceof Error ? e.message : 'That change cannot be made.');
  }
  const latest = await latestOf(store);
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
  const open = await openPromises(store, now);
  const already = new Set((await brokenBy(open, rules, now)).map((p) => p.id));
  const promises = (await brokenBy(open, next, now)).filter((p) => !already.has(p.id));
  const seen = {
    tried: latest.size,
    flips,
    promises,
    ...(c.kind === 'withdraw' ? {} : { rule: reading({ id: c.id, text: c.text, source: 'manual' }, now) }),
  };
  return { seen, next };
}

/** Changes the rules, but only for somebody who has just seen what the change does. */
async function changeRules(store: DeskStore, body: unknown, now: Date) {
  const { change, seen: count } = parsed(changeBody, body);
  if (change.kind === 'add' && change.id === 'NEW-RULE') throw new Refused(400, 'Give the new rule an id.');
  const { seen, next } = await impact(store, change, now);
  const touched = seen.flips.length + seen.promises.length;
  if (count !== touched)
    throw new Refused(
      409,
      `This change now touches ${touched}, not ${count}. Look at what it does, then confirm.`,
    );
  await store.rewrite(next);
  return { changed: true, ...seen };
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
      if (route === 'GET /lab') {
        res.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'content-security-policy': LAB_CSP,
          'x-content-type-options': 'nosniff',
          'referrer-policy': 'no-referrer',
        });
        return void res.end(LAB_PAGE);
      }
      if (!o.key) throw new Refused(503, 'The desk has no key yet. Set DESK_KEY on the function.');
      const given = req.headers['x-desk-key'];
      if (typeof given !== 'string' || !sameKey(given, o.key))
        throw new Refused(401, 'The desk key is missing or wrong.');
      const now = o.now?.() ?? new Date();
      if (route === 'POST /rehearse') return send(200, crashTest(await bodyOf(req)));
      const store = o.open();
      if (route === 'POST /check') return send(200, await check(store, await bodyOf(req), now));
      if (route === 'POST /impact') {
        const { seen } = await impact(store, parsed(impactBody, await bodyOf(req)), now);
        return send(200, seen);
      }
      if (route === 'POST /approve') return send(200, await approve(store, await bodyOf(req), now));
      if (route === 'POST /promise')
        return send(200, await promise(store, await bodyOf(req), now, offerFrom(o.offers)));
      if (route === 'POST /sweep') return send(200, await sweep(store, now));
      if (route === 'POST /rules') {
        const owner = req.headers['x-desk-owner-key'];
        if (!o.ownerKey) throw new Refused(503, 'Rules cannot be changed here. Set DESK_OWNER_KEY first.');
        if (typeof owner !== 'string' || !sameKey(owner, o.ownerKey))
          throw new Refused(401, 'Only the policy owner can change a rule.');
        return send(200, await changeRules(store, await bodyOf(req), now));
      }
      if (route === 'GET /rules')
        return send(200, { rules: (await store.rules()).map((d) => reading(d, now)) });
      if (route === 'GET /rulings')
        return send(200, {
          rulings: (await store.rulings(50)).map(({ deal: _d, owner: _o, dealKey: _k, ...r }) => r),
        });
      throw new Refused(404, 'There is nothing here. Try POST /check.');
    } catch (e) {
      if (e instanceof Refused) return send(e.status, { error: e.message });
      console.error('deal desk:', e instanceof Error ? e.message : e);
      send(500, { error: 'The desk could not check this. Nothing was approved.' });
    }
  };
}
