/**
 * The Zoho deal desk on the sample data.
 *
 *   npm run zoho              start the desk here, send it every sample deal over HTTP, record the run
 *   npm run zoho -- serve     start the desk here and leave it running, to try with curl
 *   npm run zoho -- story     one customer, from the website chat to a changed rule, over HTTP
 *   npm run zoho -- rules     show how the desk reads each rule, and which ones it cannot apply
 *   DESK_URL=https://<project>.catalystserverless.com/server/dealdesk DESK_KEY=... npm run zoho
 *                             the same deals, sent to the function deployed on Catalyst
 *
 * Here, the desk is the same handler the Catalyst function runs, with its rules
 * in memory instead of the Data Store. The run says which of the two it was.
 *
 * Every ruling is made again in this process, and its receipt must match what
 * came back over HTTP. Exits non-zero if one does not, or if a deal we labelled
 * "block" was let through.
 */
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { butForTest } from '../src/core/causation';
import { digestPayload, sha256Hex } from '../src/core/digest';
import { buildPlanEvidence } from '../src/core/planCheck';
import { replayDecision } from '../src/meko/caseFile';
import { tokensOf } from '../src/meko/court';
import { TENANT, evidenceOf } from '../src/meko/record';
import { dealSchema } from '../src/zoho/deal';
import { ruleAtDesk } from '../src/zoho/desk';
import { createDesk } from '../src/zoho/handler';
import { readRule } from '../src/zoho/reader';
import { MemoryStore } from '../src/zoho/store';
import { rulesIn, sampleDeals, sampleRules } from '../zoho/sample-data/read';

const OUT = resolve(import.meta.dirname, '../docs/zoho');
const rules = sampleRules();

const PEOPLE = [
  { email: 'director@example.com', role: 'sales director' },
  { email: 'finance@example.com', role: 'finance controller' },
];

const listen = (key: string, port: number, more: { ownerKey?: string; people?: typeof PEOPLE } = {}) =>
  new Promise<{ url: string; close: () => void }>((done) => {
    const store = new MemoryStore(rules, more.people);
    const server = createServer(
      createDesk({ open: () => store, key, ownerKey: more.ownerKey, offers: '10% off, net 30' }),
    );
    server.listen(port, '127.0.0.1', () =>
      done({
        url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        close: () => server.close(),
      }),
    );
  });

interface Answer {
  verdict: 'STOP' | 'REVIEW' | 'CLEAR' | 'UNCHECKED';
  action: 'block' | 'ask' | 'allow';
  message: string;
  receipt: string;
  plan: string;
  asOf: string;
}

async function record() {
  const remote = process.env.DESK_URL?.trim().replace(/\/+$/, '');
  if (remote && !process.env.DESK_KEY) throw new Error('Set DESK_KEY to the key of the deployed desk.');
  const key = remote ? process.env.DESK_KEY! : randomBytes(24).toString('hex');
  const desk = remote ? { url: remote, close: () => {} } : await listen(key, 0);

  const decisions: Array<{
    author: string;
    verdict: Answer['verdict'];
    tokensSent: number;
    tokensStuffed: number;
    latencyMs: number;
    [more: string]: unknown;
  }> = [];
  const replays: Array<{ planId: string; matches: boolean; receipt: string }> = [];
  const misses: string[] = [];
  const wrongReceipts: string[] = [];
  let letThrough = 0;
  let ranAt = '';
  for (const s of sampleDeals()) {
    const started = performance.now();
    const res = await fetch(`${desk.url}/check`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-desk-key': key },
      body: JSON.stringify({ asker: s.asker, recordId: s.id, deal: s.deal }),
    });
    const latencyMs = Math.round(performance.now() - started);
    if (!res.ok) throw new Error(`${s.id}: the desk answered ${res.status}: ${await res.text()}`);
    const a = (await res.json()) as Answer;
    ranAt ||= a.asOf;

    const now = new Date(a.asOf);
    const here = await ruleAtDesk({ deal: dealSchema.parse(s.deal) }, rules, now, s.asker);
    if (here.receipt !== a.receipt) wrongReceipts.push(s.id);
    if (a.action !== s.expected) misses.push(s.id);
    if (s.expected === 'block' && a.action !== 'block') letThrough++;

    const evidence = await Promise.all(here.rules.map(evidenceOf));
    const plan = (await buildPlanEvidence(TENANT, s.asker, a.plan, a.asOf)).evidence;
    const cause = butForTest({ tenantId: TENANT, plan, record: evidence, now });
    const ruleIds = here.rules.map((r) => r.id);
    const replay = await replayDecision(
      { planText: a.plan, author: s.asker, receipt: a.receipt, decisionIds: ruleIds },
      rules,
      now,
    );
    replays.push({ planId: s.id, matches: replay.matches, receipt: replay.receipt });
    const tokens = tokensOf(a.plan) + tokensOf(here.rules.map((r) => r.text).join('\n'));
    decisions.push({
      planId: s.id,
      author: s.asker,
      planText: a.plan,
      deal: dealSchema.parse(s.deal),
      expected: s.expected,
      verdict: a.verdict,
      summary: here.result.summary,
      receipt: a.receipt,
      baselineVerdict: a.verdict,
      retrieved: ruleIds.map((id) => ({ memoryId: id, decisionId: id })),
      priorRulings: [],
      repeatOf: null,
      repeatOfPlan: null,
      conflicts: here.result.conflicts,
      followed: here.result.followed,
      butFor: cause && { set: cause.set, without: cause.without },
      tokensSent: tokens,
      tokensStuffed: tokens,
      rulingMemoryId: null,
      promoted: false,
      artifactHash: await sha256Hex(JSON.stringify(a)),
      latencyMs,
      steps: [
        { agent: s.asker, action: 'POST /check', detail: `Sent the terms of ${s.id}.` },
        {
          agent: 'contextcourt-judge',
          action: a.verdict,
          detail: `Held them against ${ruleIds.length} rules in force on ${a.asOf.slice(0, 10)}.`,
        },
        { agent: 'contextcourt-clerk', action: a.action, detail: a.message },
      ],
    });
    console.log(`${s.id}  ${a.verdict.padEnd(9)} ${a.action.padEnd(5)}  ${a.message}`);
  }
  desk.close();

  const verdicts = { STOP: 0, REVIEW: 0, CLEAR: 0, UNCHECKED: 0 };
  for (const d of decisions) verdicts[d.verdict]++;
  const sum = (f: (d: (typeof decisions)[number]) => number) => decisions.reduce((n, d) => n + f(d), 0);
  const run = {
    madeAt: new Date().toISOString(),
    vocabulary: 'team',
    desk: { asExpected: decisions.length - misses.length, misses },
    run: {
      endpoint: remote ? 'desk-catalyst' : 'desk-local',
      datapackId: 'DeskRules',
      datapackName: 'DeskRules',
      decisionsOnRecord: rules.length,
      recordManifest: await digestPayload(rules),
      ranAt,
      decisions,
    },
    record: rules,
    replays,
    totals: {
      decisions: decisions.length,
      verdicts,
      tokensSent: sum((d) => d.tokensSent),
      tokensStuffed: sum((d) => d.tokensStuffed),
      reductionPct: 0,
      agreeWithBaseline: decisions.length,
      contradictionsCleared: letThrough,
      rulingsRemembered: 0,
      promoted: 0,
      repeatsRecognized: 0,
      artifacts: 0,
      agents: [...new Set(decisions.map((d) => d.author))],
      medianLatencyMs: decisions.map((d) => d.latencyMs).sort((x, y) => x - y)[decisions.length >> 1],
      mekoTokensSaved: 0,
    },
  };
  mkdirSync(OUT, { recursive: true });
  writeFileSync(resolve(OUT, 'run.json'), `${JSON.stringify(run, null, 2)}\n`);

  const replayed = replays.filter((r) => r.matches).length;
  console.log(
    `\n${run.desk.asExpected}/${decisions.length} as we expected${misses.length ? ` (not: ${misses.join(', ')})` : ''}; ` +
      `${letThrough} let through that should have been blocked; ${replayed}/${replays.length} replayed.`,
  );
  console.log(`${remote ? 'Made on Catalyst' : 'Made here, not on Zoho'}. Written to docs/zoho/run.json`);
  if (wrongReceipts.length)
    console.error(
      `A different receipt here for ${wrongReceipts.join(', ')}: are the rules there the sample rules?`,
    );
  if (letThrough > 0 || wrongReceipts.length > 0 || replayed < replays.length) process.exitCode = 1;
}

async function serve() {
  const key = process.env.DESK_KEY || randomBytes(12).toString('hex');
  const { url } = await listen(key, Number(process.env.PORT) || 8788);
  console.log(`The deal desk is at ${url}, with the sample rules in memory. Its key for this run: ${key}\n`);
  console.log(`Crash-test a Deluge function in your browser: ${url}/lab\n`);
  console.log(
    `curl -s ${url}/check -H 'x-desk-key: ${key}' -H 'content-type: application/json' \\\n` +
      `  -d '{"asker":"crm","recordId":"DEAL-1001","deal":{"amount":18000,"currency":"USD","discountPercent":30}}'`,
  );
}

/** Reads a CSV of rules, the sample's unless one is named, so a rule can be tried before it is imported. */
async function rulesRead() {
  const file = process.argv[3];
  let person = 0;
  for (const r of file ? rulesIn(readFileSync(resolve(file), 'utf8')) : rules) {
    const read = readRule(r.text);
    if (!read) person++;
    console.log(
      `${r.id}  ${r.text}\n    ${read ? `read as: ${read.text}` : 'not a limit the desk can work out. Deals it may touch go to a person.'}`,
    );
  }
  if (person)
    console.log(
      `\n${person} to look at. Plain bans such as "Free trial extensions are prohibited." still apply to notes.`,
    );
}

/** Every line is what the desk answered. Each step says what it must be, and the run fails if it is not. */
async function story() {
  const key = randomBytes(12).toString('hex');
  const ownerKey = randomBytes(12).toString('hex');
  const desk = await listen(key, 0, { ownerKey, people: PEOPLE });
  let wrong = 0;
  const step = async (
    where: string,
    did: string,
    path: string,
    body: unknown,
    want: (a: any) => boolean,
    show: (a: any) => string,
  ) => {
    const res = await fetch(desk.url + path, {
      method: 'POST',
      headers: { 'x-desk-key': key, ...(path === '/rules' ? { 'x-desk-owner-key': ownerKey } : {}) },
      body: JSON.stringify(body),
    });
    const a: any = await res.json();
    const ok = want(a);
    if (!ok) wrong++;
    console.log(`${ok ? '  ' : '✗ '}${where.padEnd(8)} ${did}\n           → ${a.error ?? show(a)}\n`);
    return a;
  };
  const save = (deal: object, promises = '') => ({
    asker: 'crm',
    name: 'Acme renewal',
    recordId: 'D-1',
    owner: 'rep@example.com',
    promises,
    deal,
  });
  const said = (a: any) => a.say;
  const ruled = (a: any) => `${a.action}: ${a.message}`;

  await step(
    'SalesIQ',
    'A customer asks for 45% off.',
    '/promise',
    { conversation: 'c1', text: 'Can I get 45% off?' },
    (a) => a.action === 'handoff',
    said,
  );
  const { promise } = await step(
    'SalesIQ',
    'The customer asks for 10% off.',
    '/promise',
    { conversation: 'c1', text: 'Can I get 10% off?' },
    (a) => a.action === 'promise',
    said,
  );
  await step(
    'CRM',
    'The rep saves the deal with 5%.',
    '/check',
    save({ discountPercent: 5 }, promise),
    (a) => a.action === 'ask',
    ruled,
  );
  await step(
    'CRM',
    'The rep types 30% and writes "sales director" on it.',
    '/check',
    save({ discountPercent: 30, approvals: 'sales director' }, promise),
    (a) => a.action === 'block',
    ruled,
  );
  const { seal } = await step(
    'CRM',
    'The rep asks properly.',
    '/check',
    save({ discountPercent: 30 }, promise),
    (a) => a.canApprove[0] === 'sales director',
    ruled,
  );
  await step(
    'Cliq',
    'The rep presses Approve.',
    '/approve',
    { seal, by: 'rep@example.com' },
    (a) => !!a.error,
    said,
  );
  await step(
    'Cliq',
    'The sales director presses Approve.',
    '/approve',
    { seal, by: PEOPLE[0]!.email },
    (a) => a.approved?.length === 1,
    (a) => a.message,
  );
  await step(
    'CRM',
    'The rep saves 30%.',
    '/check',
    save({ discountPercent: 30 }, promise),
    (a) => a.action === 'allow',
    ruled,
  );
  await step(
    'CRM',
    'The rep changes it to 35% afterwards.',
    '/check',
    save({ discountPercent: 35 }, promise),
    (a) => a.action === 'block',
    ruled,
  );
  await step(
    'CRM',
    'The rep puts it back to 30%.',
    '/check',
    save({ discountPercent: 30 }, promise),
    (a) => a.action === 'allow',
    ruled,
  );
  const change = { kind: 'add', id: 'RULE-109', text: 'No discounts above 8%.' };
  const touches = (a: any) =>
    `${a.flips.length} past deal and ${a.promises.length} customer promise would no longer fit.`;
  await step(
    'Creator',
    'The policy owner tries "No discounts above 8%."',
    '/impact',
    change,
    (a) => a.flips.length === 1 && a.promises.length === 1,
    touches,
  );
  await step(
    'Creator',
    'They confirm without having looked.',
    '/rules',
    { change, seen: 0 },
    (a) => !!a.error,
    said,
  );
  await step(
    'Creator',
    'They confirm the 2 they saw.',
    '/rules',
    { change, seen: 2 },
    (a) => a.changed === true,
    () => 'The rule is in force.',
  );
  await step(
    'Cliq',
    'The daily sweep runs.',
    '/sweep',
    {},
    (a) => a.deals.length === 1 && a.promises.length === 1,
    (a) =>
      `Deal ${a.deals[0].recordId}: ${a.deals[0].message}\n             Promise ${a.promises[0].id} (${a.promises[0].promised}) still holds until ${a.promises[0].until}.`,
  );
  desk.close();
  console.log(
    wrong
      ? `${wrong} steps did not go as they should.`
      : 'Every step went as it should. Made here, not on Zoho.',
  );
  if (wrong) process.exitCode = 1;
}

const MODES: Record<string, () => Promise<void>> = { serve, story, rules: rulesRead };
(MODES[process.argv[2] ?? ''] ?? record)().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
