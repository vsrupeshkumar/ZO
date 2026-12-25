import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { delugeAutomation } from '../../src/replay/deluge';
import { BadCase, prove, readCase, toCase } from '../../src/replay/engine/case';
import { judgeRun, readRun } from '../../src/replay/engine/crmRun';
import { explain } from '../../src/replay/engine/explain';
import { everyOrder, variations } from '../../src/replay/engine/explore';
import { automationFor, copyOf, eachMessage, type Automation } from '../../src/replay/engine/handlers';
import { keysThatFit } from '../../src/replay/engine/infer';
import { CHECKS, expectations, sumUp, trial } from '../../src/replay/engine/judge';
import { learn, type Label } from '../../src/replay/engine/learn';
import type { Delivery, Incident } from '../../src/replay/engine/model';
import { reduce } from '../../src/replay/engine/reduce';
import { SAMPLES, visits } from '../../src/replay/engine/samples';
import { testFile } from '../../src/replay/engine/testfile';
import { CatalystRuns, MemoryRuns, createReplay, runFromRows } from '../../src/replay/server';

const ROOT = resolve(import.meta.dirname, '../..');
const read = (f: string) => readFileSync(resolve(ROOT, f), 'utf8');
const w = SAMPLES.warehouse!;
const m = w.mapping;
const byDay = automationFor(['order', 'day'], m);
const byParcel = automationFor(['order', 'parcel'], m);
const said = (i: Incident, key: string[]) => sumUp(trial(i, automationFor(key, i.mapping)).outcome);
const pair = (a: string, b: string, answer: Label['answer']): Label => ({ a, b, answer });

describe('the warehouse incident', () => {
  it('goes wrong in a different way for each key, and only one key is right', () => {
    expect(said(w, [])).toBe('3 expected. 4 created. 1 repeated.');
    expect(said(w, ['order'])).toBe('3 expected. 2 created. 1 missing.');
    expect(said(w, ['order', 'day'])).toBe('3 expected. 3 created. 1 repeated. 1 missing.');
    expect(said(w, ['order', 'parcel'])).toBe('3 expected. 3 created. All right.');
  });

  it('is not noticed by checking the status or the count', () => {
    const { outcome } = trial(w, byDay);
    expect(Object.values(CHECKS).map((c) => c.passes(outcome))).toEqual([true, true, false, false]);
  });

  it('is wrong in 12 of 24 orders by day, exactly when M-02 comes before M-03, and never by parcel', () => {
    const { runs, every } = everyOrder(w, byDay);
    expect(every).toBe(true);
    expect(runs).toHaveLength(24);
    for (const r of runs) {
      expect(r.outcome.made).toBe(3);
      expect(r.outcome.status === 'wrong').toBe(r.order.indexOf('M-02') < r.order.indexOf('M-03'));
      expect(r.wrongAt === null).toBe(r.outcome.status === 'right');
    }
    expect(runs.filter((r) => r.outcome.status === 'wrong')).toHaveLength(12);
    expect(runs.filter((r) => r.causal)).toHaveLength(12);
    expect(everyOrder(w, byParcel).runs.every((r) => r.outcome.status === 'right')).toBe(true);
  });

  it('is explained from the run', () => {
    const t = trial(w, byDay);
    const [p, q] = t.outcome.rows;
    expect(explain(p!, t, w, ['order', 'day'])[1]).toBe(
      'Their keys were not the same: Day received was 2027-01-12 and 2027-01-13. So each of them made one.',
    );
    expect(explain(q!, t, w, ['order', 'day'])[1]).toContain('Order O-41, Day received 2027-01-13');
  });

  it('stays right under every change that should not matter', () => {
    const all = variations(w, byParcel);
    expect(all).toHaveLength(7);
    expect(all.filter((v) => !v.holds)).toEqual([]);
    expect(variations(w, byDay).some((v) => !v.holds)).toBe(true);
  });
});

describe('the smallest example', () => {
  it('finds two messages for each half, and three when the count must stay right', () => {
    const smallest = (want: Parameters<typeof reduce>[2], o = {}) => reduce(w, byDay, want, o)!;
    const p = smallest([{ kind: 'repeated', request: 'P' }]);
    expect(p).toMatchObject({ deliveries: ['M-01', 'M-02'], proof: 'shortest', standsIn: [] });
    const q = smallest([{ kind: 'missing', request: 'Q' }]);
    expect(q).toMatchObject({ deliveries: ['M-02', 'M-03'], proof: 'shortest', standsIn: ['M-02'] });
    const both = smallest(trial(w, byDay).outcome.failures, { countFooled: true });
    expect(both).toMatchObject({ deliveries: ['M-01', 'M-02', 'M-03'], proof: 'shortest' });
  });

  it('does not call a set the shortest when it has not tried them all', () => {
    const busy = SAMPLES.busy!;
    const f = trial(busy, byDay).outcome.failures[0]!;
    const r = reduce(busy, byDay, [f])!;
    expect(r.proof).toBe('irreducible');
    expect(r.deliveries.length).toBeLessThanOrEqual(3);
    expect(reduce(busy, byDay, [f], { budget: 3 })!.proof).toBe('incomplete');
  });

  it('gives nothing when that never went wrong', () => {
    expect(reduce(w, byParcel, [{ kind: 'missing', request: 'Q' }])).toBeNull();
  });
});

describe('finding the key from answers', () => {
  it('first thinks the parcel is enough, asks the one question that matters, then adds the order', () => {
    const two = [pair('M-01', 'M-02', 'same'), pair('M-01', 'M-03', 'separate')];
    expect(learn(w.deliveries.slice(0, 3), m, two).simplest).toEqual([['parcel']]);
    const q = learn(w.deliveries, m, two).question!;
    expect([q.b.id, q.synthetic]).toEqual(['M-04', false]);
    const l = learn(w.deliveries, m, [...two, pair('M-02', 'M-04', 'separate')]);
    expect(l.simplest).toEqual([['order', 'parcel']]);
    expect(l.allowed).toContainEqual(['order', 'parcel', 'service']);
    expect(l.ruledOut.map((r) => r.field)).toEqual(['day']);
    expect(l.question?.synthetic).toBe(true);
  });

  it('shows the chain when answers cannot all be true', () => {
    const l = learn(w.deliveries, m, [
      pair('M-01', 'M-02', 'same'),
      pair('M-02', 'M-03', 'same'),
      pair('M-01', 'M-03', 'separate'),
    ]);
    expect(l.contradictions[0]!.chain).toEqual(['M-01', 'M-02', 'M-03']);
  });

  it('asks for a better identifier when nothing tells two requests apart', () => {
    const c = SAMPLES.contradiction!;
    const l = learn(c.deliveries, m, [pair('M-01', 'M-02', 'separate')]);
    expect(l.tellApart).toEqual([['M-01', 'M-02']]);
    expect(l.simplest).toEqual([]);
  });
});

describe('the other incidents', () => {
  it.each([
    ['control', '3 expected. 3 created. All right.', '3 expected. 3 created. All right.'],
    ['retry', '1 expected. 1 created. All right.', '1 expected. 1 created. All right.'],
    ['second', '2 expected. 1 created. 1 missing.', '2 expected. 2 created. All right.'],
    ['midnight', '1 expected. 2 created. 1 repeated.', '1 expected. 1 created. All right.'],
    ['late', '2 expected. 2 created. 1 repeated. 1 missing.', '2 expected. 2 created. All right.'],
    ['replacement', '2 created. Not verified.', '1 created. Not verified.'],
    ['accounts', '2 expected. 2 created. All right.', '2 expected. 2 created. All right.'],
    ['visits', '3 expected. 3 created. 1 repeated. 1 missing.', '3 expected. 3 created. All right.'],
    ['busy', '24 expected. 9 created. 15 missing.', '24 expected. 24 created. All right.'],
  ])('%s', (name, wrong, right) => {
    const i = SAMPLES[name]!;
    expect(said(i, [i.mapping.identity[0]!, 'day'])).toBe(wrong);
    expect(said(i, i.mapping.identity)).toBe(right);
  });

  it('never calls an incident right while the owner has not decided', () => {
    for (const name of ['replacement', 'contradiction'])
      for (const key of [[], ['order'], ['order', 'day'], ['order', 'parcel']]) {
        const o = trial(SAMPLES[name]!, automationFor(key, m)).outcome;
        expect(o.status).not.toBe('right');
        expect(CHECKS.payload.passes(o)).toBe(false);
      }
    const i = SAMPLES.replacement!;
    const t = trial(i, byDay);
    expect(explain(t.outcome.rows[0]!, t, i, ['order', 'day'])[1]).toContain(
      'Only the owner can decide that',
    );
  });

  it('holds a message without a parcel number, and does not guess one', () => {
    const { ran, outcome } = trial(SAMPLES.blank!, byParcel);
    expect(ran.held).toEqual([{ delivery: 'M-02', field: 'parcel' }]);
    expect(outcome.status).not.toBe('right');
  });

  it('changes nothing but configuration for service visits', () => {
    expect(visits.identity).toEqual(['case', 'visit']);
    expect(
      everyOrder(SAMPLES.visits!, automationFor(['case', 'day'], visits)).runs.filter(
        (r) => r.outcome.status === 'wrong',
      ),
    ).toHaveLength(12);
  });
});

describe('automations that are wrong in other ways', () => {
  const made = (name: string, run: (d: readonly Delivery[]) => Delivery[], change = {}): Automation => ({
    name,
    revision: 'test',
    run: (ds, map) => ({
      effects: run(ds).map((d) => ({ from: d.id, key: null, fields: { ...copyOf(d, map), ...change } })),
      skipped: [],
      held: [],
    }),
  });
  it.each<[string, Automation]>([
    ['makes nothing', made('drop', () => [])],
    ['makes one for everything', eachMessage],
    ['makes one a day', automationFor(['day'], m)],
    ['changes what it was sent', made('changed', (ds) => [ds[0]!, ds[2]!, ds[3]!], { service: 'EXPRESS' })],
    ['uses numbers for parcels', made('numbers', (ds) => [ds[0]!, ds[2]!, ds[3]!], { parcel: '1' })],
  ])('%s', (_n, a) => {
    expect(trial(w, a).outcome.status).toBe('wrong');
  });

  it('sees when a later message was written over the first', () => {
    const express = {
      ...w,
      deliveries: w.deliveries.map((d) =>
        d.id === 'M-02' ? { ...d, fields: { ...d.fields, service: 'EXPRESS' } } : d,
      ),
    };
    const lastWins = made('last', (ds) => [ds[1]!, ds[2]!, ds[3]!]);
    const { outcome } = trial(express, lastWins);
    expect(outcome.failures).toEqual([{ kind: 'changed', request: 'P' }]);
    expect(CHECKS.identity.passes(outcome)).toBe(true);
    expect(CHECKS.payload.passes(outcome)).toBe(false);
  });
});

describe('values in keys', () => {
  const two = (a: Record<string, string>, b: Record<string, string>): Incident => ({
    ...w,
    deliveries: [a, b].map((f, n) => ({
      id: `T-${n}`,
      receivedAt: '2027-01-13T09:00:00+05:30',
      fields: { account: 'AC-7', service: 'STANDARD', ...f },
    })),
    requests: { 'T-0': 'A', 'T-1': 'B' },
  });
  it.each([
    [
      { order: 'a|b', parcel: 'c' },
      { order: 'a', parcel: 'b|c' },
    ],
    [
      { order: 'O-1', parcel: '01' },
      { order: 'O-1', parcel: '1' },
    ],
    [
      { order: 'O","parcel', parcel: '1' },
      { order: 'O', parcel: '","1' },
    ],
  ])('keeps %j apart from %j', (a, b) => {
    expect(said(two(a, b), ['order', 'parcel'])).toBe('2 expected. 2 created. All right.');
  });
  it('sees one name in two encodings, or with a space after it, as one', () => {
    const i = two({ order: 'Caf\u00e9', parcel: '1' }, { order: 'Cafe\u0301 ', parcel: '1' });
    i.requests['T-1'] = 'A';
    expect(said(i, ['order', 'parcel'])).toBe('1 expected. 1 created. All right.');
  });
  it('counts days where the warehouse is, not where this computer is', () => {
    const utc = {
      ...w,
      deliveries: w.deliveries.map((d) => ({ ...d, receivedAt: new Date(d.receivedAt).toISOString() })),
    };
    expect(said(utc, ['order', 'day'])).toBe(said(w, ['order', 'day']));
  });
});

describe('a case, and the test made from it', () => {
  const c = toCase(w, ['order', 'day'], ['order', 'parcel']);
  const dir = mkdtempSync(join(tmpdir(), 'replay-'));
  const file = join(dir, 'dispatch.test.mjs');
  writeFileSync(file, testFile(c));
  const passes = (env: Record<string, string> = {}, f = file) => {
    // Vitest's own settings would change how `node --test` reports.
    const clean = { ...process.env };
    delete clean.NODE_OPTIONS;
    delete clean.NODE_TEST_CONTEXT;
    try {
      execFileSync(process.execPath, ['--test', f], { env: { ...clean, ...env }, stdio: 'pipe' });
      return true;
    } catch {
      return false;
    }
  };

  it('fails, passes, and fails again when the old key is put back', () => {
    expect(prove(c).map((s) => [s.passed, s.asItShould])).toEqual([
      [false, true],
      [true, true],
      [false, true],
    ]);
    expect(passes()).toBe(true);
    expect(passes({ REPLAY_KEY: 'order,day' })).toBe(false);
    expect(passes({ REPLAY_KEY: '' })).toBe(false);
  });

  it('tests an automation of your own', () => {
    const own = (body: string) => {
      const f = join(dir, `own-${body.length}.mjs`);
      writeFileSync(f, `export default (ds) => ${body};`);
      return passes({ AUTOMATION: f });
    };
    expect(own('ds.filter((d) => !d.after).map((d) => d.fields)')).toBe(true);
    expect(own('ds.map((d) => d.fields)')).toBe(false);
  });

  it('comes back the same from JSON', () => {
    const back = readCase(JSON.stringify(c));
    expect(back.case).toEqual(c);
    expect(expectations(back.incident, back.incident.deliveries)).toEqual(expectations(w, w.deliveries));
  });

  it('holds nothing that can run, whatever the names are', () => {
    const odd = { ...w, title: '*/ process.exit(1) /* ${1} `', about: '\u2028</script>' };
    const f = join(dir, 'odd.test.mjs');
    writeFileSync(f, testFile(toCase(odd, ['order', 'day'], ['order', 'parcel'])));
    expect(passes({}, f)).toBe(true);
  });

  it('is refused when it is broken, was changed by hand, or holds an address or a key', () => {
    const edit = (f: (x: any) => void) => {
      const x = JSON.parse(JSON.stringify(c));
      f(x);
      return () => readCase(x);
    };
    expect(() => readCase('{')).toThrow('This is not JSON.');
    expect(edit((x) => (x.format = 'other/1'))).toThrow(BadCase);
    expect(edit((x) => (x.extra = 1))).toThrow(BadCase);
    expect(edit((x) => (x.deliveries[1].id = 'M-01'))).toThrow('two messages have the same id');
    expect(edit((x) => (x.deliveries[0].receivedAt = '2027-01-12T23:59:58'))).toThrow('offset');
    expect(edit((x) => x.expected.pop())).toThrow('does not follow');
    expect(edit((x) => (x.about = 'Ask someone@example.com'))).toThrow('e-mail address or a key');
    expect(edit((x) => (x.about = `Bearer ${'a'.repeat(30)}`))).toThrow('e-mail address or a key');
  });

  it('is not made when nothing goes wrong, or the correction is no correction', () => {
    expect(() => toCase(SAMPLES.control!, ['order', 'day'], ['order', 'parcel'])).toThrow(
      'does not go wrong',
    );
    expect(() => toCase(w, ['order', 'day'], ['order'])).toThrow('does not get this right');
    expect(() => toCase(SAMPLES.replacement!, ['order', 'day'], ['order', 'parcel'])).toThrow(
      'cannot be a test yet',
    );
  });

  it('is the one kept in the docs', () => {
    expect(JSON.parse(read('docs/replay/example/dispatch.case.json'))).toEqual(c);
    expect(read('docs/replay/example/dispatch.test.mjs')).toBe(testFile(c));
  });
});

describe('the Deluge functions', () => {
  const dg = (name: string) => delugeAutomation(read(`zoho/replay/${name}.dg`), name);
  it.each<[string, Automation]>([
    ['dispatch_by_day', byDay],
    ['dispatch_by_parcel', byParcel],
  ])('%s does what the model of it says, in all 24 orders', (name, model) => {
    const real = everyOrder(w, dg(name)).runs;
    const same = everyOrder(w, model).runs;
    expect(real).toHaveLength(24);
    real.forEach((r, n) =>
      expect(r.outcome.rows).toEqual(
        // The key is a digest there and plain text here. Everything else must be equal.
        same[n]!.outcome.rows.map((row) => ({
          ...row,
          made: row.made.map((e, k) => ({
            ...e,
            key: r.outcome.rows.find((x) => x.request === row.request)!.made[k]!.key,
          })),
        })),
      ),
    );
  });
  it('waits for a person when the parcel number is blank', () => {
    const { ran } = trial(SAMPLES.blank!, dg('dispatch_by_parcel'));
    expect(ran.held).toEqual([{ delivery: 'M-02', field: 'The message has no Parcel_No' }]);
    expect(ran.effects).toHaveLength(1);
  });
  it('keeps accounts apart', () => {
    expect(trial(SAMPLES.accounts!, dg('dispatch_by_parcel')).outcome.status).toBe('right');
  });
});

describe('a run read back from CRM', () => {
  /** What CRM would hold after the messages went through that key. */
  const rows = (key: string[], over: Record<string, unknown> = {}) => {
    const { ran } = trial(w, automationFor(key, m));
    const crm = (f: Record<string, string | null>) => ({
      Account_Code: f.account,
      Order_Code: f.order,
      Parcel_No: f.parcel,
      Service_Level: f.service,
    });
    const keyFor = (id: string) =>
      ran.effects.find((e) => e.from === (ran.skipped.find((s) => s.delivery === id)?.keptFrom ?? id))!.key;
    return {
      run: 'RUN-1',
      complete: true,
      messages: w.deliveries.map((d) => ({
        ...crm(d.fields),
        Owner: { name: 'not kept' },
        Message_ID: d.id,
        Received_At: d.receivedAt,
        Request_Code: w.requests[d.id],
        Handled: true,
        Dispatch_Key: keyFor(d.id),
      })),
      dispatches: ran.effects.map((e) => ({ ...crm(e.fields), Source_Message: e.from, Dispatch_Key: e.key })),
      ...over,
    };
  };
  const at = '2027-01-13T01:00:00.000Z';

  it('names the key behind the records without seeing the code', () => {
    for (const key of [['order'], ['order', 'day'], ['order', 'parcel']]) {
      const run = runFromRows(rows(key), at);
      expect(keysThatFit(run.deliveries, run.made, m)).toContainEqual(key);
    }
    const run = runFromRows(rows(['order', 'day']), at);
    expect(keysThatFit(run.deliveries, run.made, m)[0]).toEqual(['order', 'day']);
    expect(keysThatFit(w.deliveries, eachMessage.run(w.deliveries, m).effects, m)[0]).toEqual([]);
  });

  it('is not judged before everything is there', () => {
    const late = rows(['order', 'parcel']);
    late.dispatches.pop();
    expect(judgeRun(readRun(runFromRows(late, at))).status).toBe('incomplete');
    const cut = rows(['order', 'parcel'], { complete: false });
    expect(judgeRun(readRun(runFromRows(cut, at))).status).toBe('incomplete');
    expect(judgeRun(readRun(runFromRows(rows(['order', 'parcel']), at))).status).toBe('right');
  });

  describe('over HTTP', () => {
    const start = async (key: string | undefined, store = new MemoryRuns()) => {
      const server: Server = createServer(createReplay({ open: () => store, key, now: () => new Date(at) }));
      await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
      servers.push(server);
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      return (path: string, body?: unknown, k = 'k1') =>
        fetch(url + path, {
          headers: { 'x-replay-key': k },
          ...(body === undefined
            ? {}
            : { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) }),
        });
    };
    const servers: Server[] = [];
    afterAll(() => servers.forEach((s) => s.close()));

    it('says what is wrong, names the key, and keeps the run without other CRM fields', async () => {
      const ask = await start('k1');
      const a: any = await (await ask('/run', rows(['order', 'day']))).json();
      expect(a).toMatchObject({
        status: 'wrong',
        message: '3 expected. 3 created. 1 repeated. 1 missing.',
        keyInUse: 'Order and day received',
        otherKeys: 1,
        kept: true,
      });
      const kept = await (await ask('/run?id=RUN-1')).text();
      expect(kept).not.toContain('not kept');
      expect(readRun(JSON.parse(kept)).run.run).toBe('RUN-1');
      expect((await ask('/run?id=other')).status).toBe(404);
    });

    it('answers nobody without the key, and nobody at all when none is set', async () => {
      expect((await (await start('k1'))('/run?id=RUN-1', undefined, 'wrong')).status).toBe(401);
      const open = await start(undefined);
      expect((await open('/run?id=RUN-1')).status).toBe(503);
      expect((await open('/health')).status).toBe(200);
    });

    it('says why it refuses a run', async () => {
      const ask = await start('k1');
      expect((await ask('/run', '{')).status).toBe(400);
      expect(((await (await ask('/run', rows(['order'], { messages: [] }))).json()) as any).error).toContain(
        'no message has this run id',
      );
      expect((await ask('/run', ' '.repeat(300_000))).status).toBe(400);
    });
  });

  it('keeps every reading in the Data Store, and gives back the latest', async () => {
    const table: Record<string, unknown>[] = [];
    const store = new CatalystRuns({
      datastore: () => ({
        table: () => ({
          insertRow: async (r) => table.push(r),
          updateRow: async () => undefined,
          getPagedRows: async ({ nextToken }) => {
            const n = Number(nextToken ?? 0);
            return {
              data: table.slice(n, n + 1),
              more_records: n + 1 < table.length,
              next_token: String(n + 1),
            };
          },
        }),
      }),
    });
    await store.save('A', '2', '2027-01-02');
    await store.save('B', 'x', '2027-01-03');
    await store.save('A', '1', '2027-01-01');
    expect(await store.find('A')).toBe('2');
    expect(await store.find('C')).toBeNull();
  });
});
