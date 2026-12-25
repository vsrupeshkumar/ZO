import { useMemo, useState, type ReactNode } from 'react';
import { BadCase, prove, toCase } from '../engine/case';
import { everyOrder, variations } from '../engine/explore';
import { automationFor, type Automation } from '../engine/handlers';
import { CHECKS, trial, type Failure } from '../engine/judge';
import { inWords, learn, type Answer, type Label } from '../engine/learn';
import { labelOf, nameOf, type Delivery, type Incident } from '../engine/model';
import { reduce } from '../engine/reduce';
import { testFile } from '../engine/testfile';
import { CROSS, Icon, TICK } from './Board';

export const keyWords = (key: readonly string[], i: Incident) =>
  key.length ? inWords(key, i.mapping).toLowerCase() : 'message';

const Verdict = ({ ok, children }: { ok: boolean; children: ReactNode }) => (
  <span className={`verdict ${ok ? 'ok' : 'bad'}`}>
    <Icon d={ok ? TICK : CROSS} />
    {children}
  </span>
);
const Message = ({ d, i, note }: { d: Delivery; i: Incident; note?: string }) => (
  <span className="message">
    <b>{nameOf(d.fields, i.mapping)}</b>
    <span>
      {d.receivedAt.slice(0, 10)} {d.receivedAt.slice(11, 19)}
    </span>
    <span>{note ?? d.id}</span>
  </span>
);

const PROOF = {
  shortest: 'Every smaller set was tried, and none goes wrong this way.',
  irreducible:
    'Take any one of these away and it no longer goes wrong. A shorter set of others was not ruled out.',
  incomplete: 'The search stopped early, so this may not be the smallest.',
};

export function Smallest({
  incident: i,
  automation: a,
  onUse,
}: {
  incident: Incident;
  automation: Automation;
  onUse: (ids: string[]) => void;
}) {
  const { outcome } = trial(i, a);
  const [at, setAt] = useState(0);
  const wants: { name: string; want: Failure[]; countFooled?: boolean }[] = outcome.failures
    .slice(0, 8)
    .map((f) => ({
      name: `${f.kind === 'repeated' ? 'Repeated' : f.kind === 'missing' ? 'Missing' : 'Changed'} ${
        'request' in f ? outcome.rows.find((r) => r.request === f.request)!.name : f.name
      }`,
      want: [f],
    }));
  if (outcome.failures.length > 1 && outcome.failures.length < 5 && CHECKS.count.passes(outcome))
    wants.push({ name: 'All of it, with the right count', want: outcome.failures, countFooled: true });
  const pick = wants[Math.min(at, wants.length - 1)];
  const got = useMemo(
    () => (pick ? reduce(i, a, pick.want, pick.countFooled ? { countFooled: true } : {}) : null),
    [i, a, pick?.name],
  );
  if (!pick || !got) return <p>Nothing goes wrong here, so there is nothing to make smaller.</p>;
  const by = new Map(i.deliveries.map((d) => [d.id, d]));
  return (
    <>
      <h2>
        {got.deliveries.length} of {i.deliveries.length} messages are enough to see it
      </h2>
      <div className="choices" role="group" aria-label="What to explain">
        {wants.map((w, n) => (
          <button key={w.name} type="button" aria-pressed={w === pick} onClick={() => setAt(n)}>
            {w.name}
          </button>
        ))}
      </div>
      <ol className="messages">
        {got.deliveries.map((id) => (
          <li key={id}>
            <Message d={by.get(id)!} i={i} />
          </li>
        ))}
      </ol>
      <p>
        {PROOF[got.proof]}{' '}
        {got.standsIn.map(
          (id) => `${id} was a repeat of ${by.get(id)?.after}. Here it stands for the first one seen. `,
        )}
      </p>
      <button type="button" className="main" onClick={() => onUse(got.deliveries)}>
        Keep only these messages
      </button>
      <details>
        <summary>{got.tried} sets tried</summary>
        <ul className="trace">
          {got.trace.slice(0, 200).map((t, n) => (
            <li key={n}>
              <Verdict ok={!t.same}>{t.kept.join(', ') || 'none'}</Verdict>{' '}
              {t.same ? 'still goes wrong' : 'does not go wrong this way'}
            </li>
          ))}
        </ul>
      </details>
    </>
  );
}

const ANSWERS: [Answer, string][] = [
  ['same', 'The same request'],
  ['separate', 'Two requests'],
  ['unsure', 'Not sure'],
];

export function RightKey(p: {
  incident: Incident;
  current: readonly string[];
  labels: Label[];
  setLabels: (l: Label[]) => void;
  onUse: (key: string[]) => void;
}) {
  const { incident: i, labels, current } = p;
  const m = i.mapping;
  const l = useMemo(() => learn(i.deliveries, m, labels), [i, m, labels]);
  const by = new Map(i.deliveries.map((d) => [d.id, d]));
  const best = l.simplest.length === 1 ? l.simplest[0]! : null;
  const q = l.question;
  const answer = (a: Answer) => p.setLabels([...labels, { a: q!.a.id, b: q!.b.id, answer: a }]);
  const odd = labels.filter((x) => {
    const [ra, rb] = [i.requests[x.a], i.requests[x.b]];
    return ra && rb && x.answer !== 'unsure' && (ra === rb) !== (x.answer === 'same');
  });
  const compared = [current, ...(best && best.join() !== current.join() ? [best] : [])];
  const sums = compared.map((k) => ({
    key: k,
    outcome: trial(i, automationFor(k, m)).outcome,
    changes: variations(i, automationFor(k, m)),
  }));
  return (
    <>
      <h2>{best ? `One ${m.noun} for each ${keyWords(best, i)}` : `What makes a ${m.noun} a new one?`}</h2>
      {l.contradictions.map((c) => (
        <p key={c.chain.join()} className="notice">
          These answers cannot all be true: {c.chain.join(' is the same as ')}, but {c.separate.join(' and ')}{' '}
          are two requests. Take one of them back.
        </p>
      ))}
      {l.tellApart.map(([a, b]) => (
        <p key={a + b} className="notice">
          {a} and {b} are two requests, but no field tells them apart. The sender has to add something that
          does, such as a request number.
        </p>
      ))}
      {odd.length > 0 && (
        <p className="notice">
          Your answer on {odd.map((x) => `${x.a} and ${x.b}`).join(', ')} differs from who asked for what in
          the message list. Correct one of the two.
        </p>
      )}
      {best && (
        <p>
          {l.allowed.length > 1
            ? `${l.allowed.length} keys fit your answers. This is the one with the fewest fields.`
            : 'No other key fits your answers.'}
        </p>
      )}
      {l.simplest.length > 1 && labels.length > 0 && (
        <p>
          These all fit so far: {l.simplest.map((s) => keyWords(s, i)).join('; ')}. One more answer can tell
          them apart.
        </p>
      )}
      {q && !l.contradictions.length && (
        <div className="question">
          <h3>
            {q.synthetic
              ? `A made-up pair. If it happened, would it be one ${m.noun} or two?`
              : 'Do these two ask for the same thing?'}
          </h3>
          <div className="pair">
            <Message d={q.a} i={i} />
            <Message
              d={q.b}
              i={i}
              note={
                q.synthetic
                  ? `made up: ${q.differ.map((f) => `${labelOf(m, f).toLowerCase()} is ${q.b.fields[f] ?? 'another day'}`).join(', ')}`
                  : q.b.id
              }
            />
          </div>
          <div className="choices" role="group" aria-label="Your answer">
            {ANSWERS.map(([a, words]) => (
              <button key={a} type="button" onClick={() => answer(a)}>
                {words}
              </button>
            ))}
          </div>
        </div>
      )}
      {labels.length > 0 && (
        <ul className="answers">
          {labels.map((x, n) => (
            <li key={n}>
              {x.a} and {x.b}: {ANSWERS.find(([a]) => a === x.answer)![1].toLowerCase()}
              <button
                type="button"
                className="quiet"
                onClick={() => p.setLabels(labels.filter((_x, k) => k !== n))}
              >
                Take back
              </button>
            </li>
          ))}
        </ul>
      )}
      {best && best.join() !== current.join() && (
        <button type="button" className="main" onClick={() => p.onUse(best)}>
          Use this key
        </button>
      )}
      <h3>{compared.length > 1 ? 'Now, and with the correction' : 'How the key in use does'}</h3>
      <div className="scroll">
        <table className="compare">
          <thead>
            <tr>
              <th scope="col">Check</th>
              {compared.map((k) => (
                <th key={k.join()} scope="col">
                  Each {keyWords(k, i)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {Object.values(CHECKS).map((c) => (
              <tr key={c.name}>
                <th scope="row">{c.name}</th>
                {sums.map((s) => (
                  <td key={s.key.join()}>
                    {s.outcome.status === 'unverified' && c !== CHECKS.status ? (
                      'Not verified'
                    ) : (
                      <Verdict ok={c.passes(s.outcome)}>{c.passes(s.outcome) ? 'Passes' : 'Fails'}</Verdict>
                    )}
                  </td>
                ))}
              </tr>
            ))}
            {sums[0]!.changes.map((v, n) => (
              <tr key={v.name} className={n ? '' : 'group'}>
                <th scope="row">{v.name}</th>
                {sums.map((s) => (
                  <td key={s.key.join()}>
                    {s.outcome.status === 'unverified' ? (
                      'Not verified'
                    ) : (
                      <Verdict ok={s.changes[n]!.holds}>
                        {s.changes[n]!.holds ? 'Still right' : 'Goes wrong'}
                      </Verdict>
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <details>
        <summary>Fields it may use</summary>
        <ul className="answers">
          {m.fields.map((f) => {
            const out = l.ruledOut.find((r) => r.field === f.name);
            return (
              <li key={f.name}>
                <b>{f.label}</b>{' '}
                {f.use === 'excluded'
                  ? f.why
                  : out
                    ? out.missing
                      ? `Out: it is blank on ${out.a} or ${out.b}.`
                      : `Out: it differs between ${out.a} and ${out.b}, which are the same request.`
                    : 'Can be used.'}
              </li>
            );
          })}
          <li>
            <b>Message id and exact time</b> Never used: they are new each time a message is sent again.
          </li>
        </ul>
      </details>
      {labels.some((x) => !by.has(x.a) || !by.has(x.b)) && (
        <p>Answers about made-up pairs count only for the question they were given to.</p>
      )}
    </>
  );
}

export function Orders({
  incident: i,
  automation: a,
  onOpen,
}: {
  incident: Incident;
  automation: Automation;
  onOpen: (ids: string[]) => void;
}) {
  const [causal, setCausal] = useState(false);
  const all = useMemo(() => everyOrder(i, a), [i, a]);
  const runs = all.runs.filter((r) => !causal || r.causal);
  const bad = runs.filter((r) => r.outcome.status !== 'right');
  const missed = bad.filter((r) => CHECKS.count.passes(r.outcome)).length;
  return (
    <>
      <h2>
        {bad.length
          ? `Wrong in ${bad.length} of ${runs.length} orders`
          : `Right in all ${runs.length} orders`}
      </h2>
      <p>
        {all.every
          ? 'These are all the orders there are.'
          : `These are ${all.runs.length} of the many orders there are, the same ones each time.`}{' '}
        {missed > 0 &&
          `${missed === bad.length ? 'Every time' : `In ${missed} of the wrong ones`} the number of records is right, so counting would not notice. `}
        Worked out on this page. None of these ran in Zoho.
      </p>
      {i.deliveries.some((d) => d.after) && (
        <label className="tick">
          <input type="checkbox" checked={causal} onChange={(e) => setCausal(e.target.checked)} />
          Only orders where a repeat comes after the message it repeats
        </label>
      )}
      <ul className="orders">
        {runs.slice(0, 60).map((r) => {
          const ok = r.outcome.status === 'right';
          return (
            <li key={r.order.join()}>
              <button type="button" className={ok ? 'ok' : 'bad'} onClick={() => onOpen(r.order)}>
                <Icon d={ok ? TICK : CROSS} />
                <span>
                  {r.order.slice(0, 8).join(' ')}
                  {r.order.length > 8 && ' …'}
                </span>
                <small>{ok ? 'Right' : r.wrongAt ? `Wrong from ${r.wrongAt}` : 'Not verified'}</small>
              </button>
            </li>
          );
        })}
      </ul>
      {runs.length > 60 && <p>The first 60 are shown. All {runs.length} are counted.</p>}
    </>
  );
}

function save(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = Object.assign(document.createElement('a'), { href: url, download: name });
  link.click();
  URL.revokeObjectURL(url);
}

export function SaveTest(p: {
  incident: Incident;
  current: readonly string[];
  /** The last key that went wrong. */
  before: readonly string[];
}) {
  const { incident: i, current } = p;
  const m = i.mapping;
  const [chosen, setChosen] = useState<string | null>(null);
  const fields = m.fields.filter((f) => f.use === 'candidate').map((f) => f.name);
  const wrongNow = trial(i, automationFor(current, m)).outcome.status === 'wrong';
  // Keys that go wrong here, so a test can be made to catch them.
  const wrongs = useMemo(() => {
    const sets = Array.from({ length: 2 ** fields.length }, (_, n) => fields.filter((_f, k) => (n >> k) & 1));
    return sets
      .filter((s) => trial(i, automationFor(s, m)).outcome.status === 'wrong')
      .sort((a, b) => a.length - b.length);
  }, [i]);
  const fallback = wrongNow ? current : (wrongs.find((w) => w.join() === p.before.join()) ?? wrongs[0]);
  const wrong = (chosen === null ? undefined : wrongs.find((w) => w.join() === chosen)) ?? fallback;
  const right = wrongNow ? m.identity : current.length ? current : m.identity;
  const made = useMemo(() => {
    if (!wrong) return { error: 'No key goes wrong on these messages, so there is nothing to catch.' };
    try {
      const c = toCase(i, wrong, right);
      return { c, steps: prove(c), error: '' };
    } catch (e) {
      if (e instanceof BadCase) return { error: e.message };
      throw e;
    }
  }, [i, wrong?.join(), right.join()]);
  const name = m.noun.replace(/\W+/g, '-');
  return (
    <>
      <h2>The next developer gets this incident as a test</h2>
      {wrongs.length > 0 && (
        <label className="field">
          The test must catch one {m.noun} for each
          <select value={wrong?.join()} onChange={(e) => setChosen(e.target.value)}>
            {wrongs.map((w) => (
              <option key={w.join()} value={w.join()}>
                {keyWords(w, i)}
              </option>
            ))}
          </select>
        </label>
      )}
      {'steps' in made && made.steps && made.c ? (
        <>
          <ol className="proof">
            {made.steps.map((s) => (
              <li key={s.step}>
                <b>{s.step}</b>
                <span>Each {keyWords(s.step === 'Corrected' ? right : wrong!, i)}</span>
                <Verdict ok={s.passed}>{s.passed ? 'Test passes' : 'Test fails'}</Verdict>
                <small>{s.found}</small>
              </li>
            ))}
          </ol>
          <div className="choices">
            <button
              type="button"
              className="main"
              onClick={() => save(`${name}.test.mjs`, testFile(made.c), 'text/javascript')}
            >
              Download the test
            </button>
            <button
              type="button"
              onClick={() =>
                save(`${name}.case.json`, `${JSON.stringify(made.c, null, 2)}\n`, 'application/json')
              }
            >
              Download the case
            </button>
          </div>
          <p>
            The test needs Node.js and nothing else: <code>node --test {name}.test.mjs</code>. The case can be
            opened here again.
          </p>
        </>
      ) : (
        <p className="notice">{made.error}</p>
      )}
    </>
  );
}
