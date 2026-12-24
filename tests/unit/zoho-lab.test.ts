/** The crash-test lab: Deluge run, broken at every call, judged and repaired. */
import { createHash } from 'node:crypto';
import { globSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDesk } from '../../src/zoho/handler';
import { runLab, scenarioSchema, whyNot } from '../../src/zoho/lab/lab';
import { NotUnderstood, parseDeluge } from '../../src/zoho/lab/parse';
import { rehearse, serious, type Rehearsal } from '../../src/zoho/lab/rehearse';
import { LAB_MARK, labHtml } from '../../src/zoho/lab/report';
import { runDeluge } from '../../src/zoho/lab/run';
import { DelugeError, text, type Value } from '../../src/zoho/lab/value';
import type { Scenario } from '../../src/zoho/lab/world';

const ROOT = join(__dirname, '..', '..');
const read = (f: string) => readFileSync(join(ROOT, f), 'utf8');

/** Runs a script that calls nothing outside. */
const value = (script: string, given: Record<string, Value> = {}) => {
  const r = runDeluge(parseDeluge(script), { given, now: Date.UTC(2027, 0, 15, 9), alerts: [] }).next();
  if (!r.done) throw new Error(`called ${r.value.task}`);
  return text(r.value);
};
const problems = (r: Rehearsal) => r.findings.filter(serious).map((f) => `${f.problem} ${f.what}`);
const DEAL: Scenario = { given: { id: 7 }, records: { 'crm.Deals': [{ id: 7, Stage: 'Won', Amount: 50 }] } };
const TASK = 't = Map(); t.put("Subject","Call"); t.put("What_Id",id);';

describe('Deluge', () => {
  it.each([
    ['return 1 + 2 * 3;', '7'],
    ['return "a" + 1 + null;', 'a1null'],
    ['x = 5; x += 2; return x;', '7'],
    ['m = {"a":1,"b":{2,3}}; return m.get("b").get(1);', '3'],
    ['m = Map(); m.put("k","v"); return m.toString();', '{"k":"v"}'],
    ['c = Collection("Name":"Shawn"); c.insert("Company":"Zoho"); return c.get("Company");', 'Zoho'],
    ['s = ""; for each x in {"a","b"} { s = s + x; } return s;', 'ab'],
    ['s = 0; for each index i in {"a","b"} { s = s + i; } return s;', '1'],
    ['for each x in {1,2,3} { if(x == 2) { break; } } return x;', '2'],
    ['if(1 == 2) { return "a"; } else if(2 == 2) { return "b"; } else { return "c"; }', 'b'],
    ['try { x = List(); x.get(3); } catch (e) { return e.type + e.lineNo; }', 'System1'],
    ['try { throw "no"; } catch (e) { return e.message + e.type; }', 'noUser'],
    ['return "a,b".toList().size();', '2'],
    ['return ifnull(null,"x");', 'x'],
    ['/* c */ return "x"; // d', 'x'],
    ['return zoho.currentdate.addDay(20).toString("yyyy-MM-dd");', '2027-02-04'],
    ['return zoho.encryption.md5("a");', '0cc175b9c0f1b6a831c399e269772661'],
    ['return 5725767000000774010;', '5725767000000774010'],
    ['string a.b(int n) { return n; }', '4', { n: 4 }],
    ['string a.b(int n) { return a.twice(n); } string a.twice(int n) { return n * 2; }', '8', { n: 4 }],
  ] as [string, string, Record<string, Value>?][])('%s', (script, want, given) => {
    expect(value(script, given)).toBe(want);
  });

  it('stops at what it does not know, with the line, instead of guessing', () => {
    expect(() => parseDeluge('x = 1;\ny = Orders[Total > 5];')).toThrow(NotUnderstood);
    for (const s of [
      'x = 1;\ny = x.fly();',
      '\nzoho.sheet.createWorkbook("a");',
      '\nzoho.crm.massDelete("Leads");',
    ])
      try {
        runLab(s, {});
        expect.unreachable();
      } catch (e) {
        expect(whyNot(e)).toMatch(/^Line 2: The lab does not know/);
      }
    expect(() => value('return nobody;')).toThrow(DelugeError);
  });

  it('gives a script nothing of the machine it runs on', () => {
    for (const s of [
      'return constructor;',
      'x = Map(); return x.constructor("a");',
      'x = "a"; return x.__proto__();',
      'return zoho.crm.getOrgVariable("constructor").toString();',
      'x = Map(); x.put("__proto__",{"a":1}); y = Map(); return y.get("a").toString();',
      'return process.env;',
    ])
      expect(() => rehearse(s, {}), s).toThrow();
    expect(({} as { a?: unknown }).a).toBeUndefined();
  });

  it('comes back from a script that never would', () => {
    const t = Date.now();
    for (const s of [
      'while(true) { x = 1; }',
      's = "aaaaaaaaaa"; while(true) { s = s + s; }',
      'l = List(); while(true) { l.add("x"); }',
      'x = {1}; while(true) { x.addAll(x); }',
      'return "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa!".matches("(a+)+");',
      'return "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa!".matches("a?a?a?a?a?a?a?a?a?a?a?a?aaaaaaaaaaaa");',
      'm = Map(); m.put("m",m); return m.toString();',
      'void a.b() { a.b(); }',
      `x = ${'('.repeat(5000)}1;`,
      `x = 1${'+1'.repeat(14000)};`,
      'while(true) { zoho.cliq.postToUser("a","b"); }',
    ])
      expect(() => runLab(s, {}, { time: 2000 }), s.slice(0, 40)).toThrow(
        /Line \d*|lab|already fails|nested|times/,
      );
    const deep = JSON.parse(`${'['.repeat(9000)}${']'.repeat(9000)}`) as unknown;
    expect(() => runLab('return 1;', { given: { deep } })).toThrow();
    expect(Date.now() - t).toBeLessThan(20_000);
  });
});

describe('what a failure leaves behind', () => {
  it('a plain create is made again by every rerun', () => {
    const r = rehearse(`void a.b(int id) { ${TASK} zoho.crm.createRecord("Tasks",t); }`, DEAL);
    expect(problems(r)).toEqual(['twice create a CRM task', 'silent create a CRM task']);
    expect(r.findings[0]!.story).toEqual([
      'Line 1: create a CRM task: done.',
      'The same event runs again.',
      'Line 1: create a CRM task: done.',
    ]);
    expect(r.skipped).toBe(0);
  });

  it('search before create is not enough: search is behind, and two runs can overlap', () => {
    const script = `void a.b(int id) { ${TASK}
      found = zoho.crm.searchRecords("Tasks","((What_Id:equals:" + id + ")and(Subject:equals:Call))");
      if(found.size() == 0) { r = zoho.crm.createRecord("Tasks",t); if(r.get("id") == null) { throw "no"; } } }`;
    const r = rehearse(script, DEAL);
    const how = (kind: 'lagging' | 'overlap') => r.tries.filter((t) => t.plan[kind] && t.bad).length;
    expect([how('lagging') > 0, how('overlap') > 0]).toEqual([true, true]);
    // A search Zoho refuses answers with an error that is not empty, so this script takes it for a found task.
    expect(problems(r)).toEqual(['twice create a CRM task', 'silent create a CRM task']);
  });

  it('a key in a unique field holds in every case', () => {
    const script = `void a.b(int id) { ${TASK} t.put("Once_Key","call-" + id);
      r = zoho.crm.createRecord("Tasks",t); if(r.get("id") == null && r.get("code") != "DUPLICATE_DATA") { throw "no"; } }`;
    const r = rehearse(script, { ...DEAL, unique: { 'crm.Tasks': ['Once_Key'] } });
    expect(problems(r)).toEqual([]);
    expect(r.bad).toBe(0);
    // The same script without the unique field is not safe: the lab does not take the script's word for it.
    expect(rehearse(script, DEAL).bad).toBeGreaterThan(0);
  });

  it('marking it done before doing it loses the work', () => {
    const script = `void a.b(int id) { d = zoho.crm.getRecordById("Deals",id);
      if(d.get("Stage") == null) { throw "no deal"; }
      if(d.get("Done") == null) { u = zoho.crm.updateRecord("Deals",id,{"Done":"yes"}); if(u.get("id") == null) { throw "no"; }
        ${TASK} r = zoho.crm.createRecord("Tasks",t); if(r.get("id") == null) { throw "no"; } } }`;
    expect(problems(rehearse(script, DEAL))).toContain('never create a CRM task');
  });

  it('a gap somebody is told about is not a silent one', () => {
    const quiet = `try { ${TASK} zoho.crm.createRecord("Tasks",t); } catch (e) { info e; }`;
    const loud = `try { ${TASK} r = zoho.crm.createRecord("Tasks",t); if(r.get("id") == null) { throw "no"; } } catch (e) { zoho.cliq.postToChannel("ops","No task for " + id); }`;
    expect(problems(rehearse(quiet, DEAL))).toContain('silent create a CRM task');
    expect(problems(rehearse(loud, DEAL))).not.toContain('silent create a CRM task');
  });

  it('dates that move between runs are not findings', () => {
    const script =
      'x = zoho.crm.updateRecord("Deals",id,{"Seen":zoho.currenttime.toString()}); if(x.get("id") == null) { throw "no"; }';
    expect(problems(rehearse(script, DEAL))).toEqual([]);
  });

  it('a web address: asked when unsaid, held to it when said, and an idempotency key counts', () => {
    const post = (headers = '') =>
      `r = invokeurl [ url :"https://pay.example/charge" type :POST ${headers} ]; if(r.get("ok") == null) { throw "no"; }`;
    const web = (repeats?: 'safe' | 'harmful'): Scenario => ({
      web: [{ url: 'pay.example', reply: { ok: 1 }, ...(repeats ? { repeats } : {}) }],
    });
    const unsaid = rehearse(post(), web());
    expect([unsaid.bad, unsaid.findings.map((f) => f.problem)]).toEqual([0, ['twice']]);
    expect(rehearse(post(), web('safe')).findings).toEqual([]);
    expect(problems(rehearse(post(), web('harmful')))).toEqual(['twice POST https://pay.example/charge']);
    expect(rehearse(post('headers:{"Idempotency-Key":"k1"}'), web('harmful')).findings).toEqual([]);
  });

  it('says when it ran out of room, and when the scenario does not fit', () => {
    const r = rehearse(`void a.b(int id) { ${TASK} zoho.crm.createRecord("Tasks",t); }`, DEAL, { most: 2 });
    expect([r.tried, r.skipped > 0]).toEqual([2, true]);
    expect(() =>
      rehearse('x = zoho.crm.getRecordById("Deals",9); y = x.get("Owner").get("id");', DEAL),
    ).toThrow(/already fails/);
    expect(rehearse('try { x = List(); x.get(1); } catch (e) { info e; }', {}).caught[0]).toMatch(/^line 1/);
  });
});

describe('the sample, and the scripts in this repository', () => {
  const script = read('zoho/lab/won_deal.dg');
  const scenario = scenarioSchema.parse(JSON.parse(read('zoho/lab/won_deal.json')));
  const lab = runLab(script, scenario);

  it('finds the second invoice and puts an amount on it', () => {
    const f = lab.rehearsal.findings[0]!;
    expect([f.problem, f.line, f.kind, f.amount]).toEqual(['twice', 18, 'money', 18000]);
  });

  it('gives the figures the documents give', () => {
    const said = `${lab.rehearsal.bad} of ${lab.rehearsal.tried} to ${lab.repair!.after.bad} of ${lab.repair!.after.tried}`;
    for (const f of ['README.md', 'docs/zoho/SUBMISSION.md'])
      expect(read(f).includes(said), `${f} should say ${said}`).toBe(true);
  });

  it('the fix does the same job, and what stays open is only two runs at once', () => {
    const { script: fixed, scenario: s, after } = lab.repair!;
    const again = rehearse(fixed, s);
    expect([again.bad, again.tried]).toEqual([after.bad, after.tried]);
    expect(again.tries.filter((t) => t.bad).every((t) => t.plan.overlap)).toBe(true);
    expect(problems(again)).toEqual(['twice create a Books invoice']);
  });

  it('is the same every time', () => {
    expect(runLab(script, scenario)).toEqual(lab);
  });

  it('offers no fix when it has none', () => {
    const r = runLab('zoho.creator.createRecord("me","app","Orders",{"A":"1"},Map(),"c");', {});
    expect([r.rehearsal.bad > 0, r.repair]).toEqual([true, null]);
  });

  const own = globSync('zoho/**/*.dg', { cwd: ROOT }).filter(
    (f) => !f.includes('lab') && !f.includes('node_modules'),
  );
  it.each(own)('%s survives', (f) => {
    const beside = globSync(f.replace(/\.dg$/, '.json'), { cwd: ROOT })[0];
    const r = runLab(read(f), beside ? scenarioSchema.parse(JSON.parse(read(beside))) : undefined);
    expect([problems(r.rehearsal), r.rehearsal.skipped, r.rehearsal.caught]).toEqual([[], 0, []]);
  });

  it('the report shows both maps and escapes what the script says', () => {
    const page = labHtml('<b>x', script, lab);
    expect(page.startsWith(LAB_MARK)).toBe(true);
    expect(page).toContain('With the fix');
    expect(page).not.toContain('<b>x');
    expect(page).not.toMatch(/<script|https?:\/\//);
  });
});

describe('POST /rehearse', () => {
  let server: Server | undefined;
  afterEach(() => server?.close());
  const post = async (body: unknown, key = 'k') => {
    const desk = createDesk({
      open: () => {
        throw new Error('the lab must not open the store');
      },
      key: 'k',
    });
    server = createServer(desk);
    await new Promise<void>((done) => server!.listen(0, '127.0.0.1', done));
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/rehearse`, {
      method: 'POST',
      headers: { 'x-desk-key': key },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as any };
  };

  it('blocks, explains and hands over the safer script', async () => {
    const r = await post({
      script: read('zoho/lab/won_deal.dg'),
      scenario: JSON.parse(read('zoho/lab/won_deal.json')),
    });
    expect([r.status, r.body.action]).toEqual([200, 'block']);
    expect(r.body.fix.script).toContain('Once_Key');
    expect(r.body.fix.stillOpen).toHaveLength(1);
  });

  it('serves the page without the key, and lets it run only its own script', async () => {
    server = createServer(createDesk({ open: () => expect.unreachable(), key: undefined }));
    await new Promise<void>((done) => server!.listen(0, '127.0.0.1', done));
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/lab`);
    const page = await res.text();
    const js = /<script>([\s\S]*)<\/script>/.exec(page)![1]!;
    const sha = createHash('sha256').update(js).digest('base64');
    expect(res.headers.get('content-security-policy')).toContain(`script-src 'sha256-${sha}'`);
    expect(page).toContain('Break it');
    server.close();
    expect((await post({ script: 'return 1;', page: true })).body.page).toContain(LAB_MARK);
  });

  it('never says yes on a guess', async () => {
    expect((await post({ script: 'return 1;' })).body.action).toBe('ask');
    server?.close();
    expect((await post({ script: 'return 1;', scenario: {} })).body.action).toBe('allow');
  });

  it('needs the key, and says which line it could not run', async () => {
    expect((await post({ script: 'x = 1;' }, 'wrong')).status).toBe(401);
    server?.close();
    const r = await post({ script: 'x = 1;\ny = ;' });
    expect([r.status, r.body.error]).toEqual([422, 'Not tested. Line 2: Expected a value, found ";".']);
    server?.close();
    expect((await post({ script: 'x = 1;', scenario: { records: { Deals: [] } } })).status).toBe(400);
  });
});
