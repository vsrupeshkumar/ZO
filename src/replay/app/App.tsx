import { useEffect, useMemo, useRef, useState } from 'react';
import { BadCase, readCase } from '../engine/case';
import { judgeRun, readRun, recorded, type CrmRun } from '../engine/crmRun';
import { explain } from '../engine/explain';
import { automationFor } from '../engine/handlers';
import { keysThatFit } from '../engine/infer';
import { expectations, sumUp, trial } from '../engine/judge';
import type { Label } from '../engine/learn';
import type { Incident } from '../engine/model';
import { SAMPLES } from '../engine/samples';
import { Board, isOpen } from './Board';
import { Editor } from './Editor';
import { Orders, RightKey, SaveTest, Smallest, keyWords } from './Tabs';

const TABS = [
  ['smallest', 'Smallest example'],
  ['key', 'Compare a correction'],
  ['orders', 'Other orders'],
  ['save', 'Save as test'],
] as const;
type Tab = (typeof TABS)[number][0];

interface State {
  name: string;
  incident: Incident;
  key: string[];
  /** The last key that went wrong, so that a test can catch it after the correction. */
  wrong: string[];
  labels: Label[];
  /** Set when the records were read from CRM, not worked out here. */
  read: CrmRun | null;
}
const startKey = (i: Incident) => [i.mapping.identity[0]!, 'day'];
const sample = (name: string): State => {
  const incident = SAMPLES[name]!;
  return { name, incident, key: startKey(incident), wrong: startKey(incident), labels: [], read: null };
};

/** Keeps a code such as M-03 on one line. */
const Tied = ({ children }: { children: string }) => (
  <>
    {children.split(/(\S+-\S+)/).map((w, n) =>
      n % 2 ? (
        <span key={n} className="tied">
          {w}
        </span>
      ) : (
        w
      ),
    )}
  </>
);

export function App() {
  const [s, setS] = useState(() => sample('warehouse'));
  const [step, setStep] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [chosen, setChosen] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('smallest');
  const [asRead, setAsRead] = useState(false);
  const [problem, setProblem] = useState('');
  const file = useRef<HTMLInputElement>(null);
  const { incident: i, key } = s;
  const m = i.mapping;
  const total = i.deliveries.length;
  const upTo = step ?? total;

  const automation = useMemo(() => automationFor(key, m), [key, m]);
  const observed = asRead && s.read;
  const shown = useMemo(
    () =>
      trial(
        i,
        observed ? recorded(observed.made) : automation,
        i.deliveries.slice(0, observed ? total : upTo),
      ),
    [i, automation, observed, upTo, total],
  );
  const { outcome } = shown;
  const row =
    outcome.rows.find((r) => r.request === chosen) ??
    outcome.rows.find((r) => r.made.length === 0) ??
    outcome.rows.find((r) => r.made.length > 1);

  const open = (next: State, read = false) => {
    setS(next);
    setStep(null);
    setPlaying(false);
    setChosen(null);
    setAsRead(read);
    setProblem('');
  };
  const setKey = (next: string[]) => {
    const wrong = trial(i, automation).outcome.status === 'wrong' ? key : s.wrong;
    setS({ ...s, key: next, wrong });
  };
  /** Records read from CRM belong to the messages they were read with. */
  const change = (incident: Incident) => {
    setS({ ...s, incident, read: null });
    setAsRead(false);
    setStep(null);
    setPlaying(false);
  };
  useEffect(() => {
    if (!playing) return;
    if (upTo >= total) {
      setPlaying(false);
      setStep(null);
      return;
    }
    const t = setTimeout(() => setStep(upTo + 1), 900);
    return () => clearTimeout(t);
  }, [playing, upTo, total]);

  const openFile = async (f: File) => {
    try {
      if (f.size > 1_000_000) throw new BadCase('This file is too large for a case.');
      let value: unknown;
      try {
        value = JSON.parse(await f.text());
      } catch {
        throw new BadCase('This is not JSON.');
      }
      if ((value as { format?: unknown } | null)?.format === 'contextcourt-replay-run/1') {
        const { run, incident } = readRun(value);
        const key = keysThatFit(run.deliveries, run.made, run.mapping)[0] ?? startKey(incident);
        open({ name: '', incident, key, wrong: key, labels: [], read: run }, true);
      } else {
        const { case: c, incident } = readCase(value);
        open({ name: '', incident, key: c.wrong.key, wrong: c.wrong.key, labels: [], read: null });
      }
    } catch (e) {
      if (!(e instanceof BadCase)) throw e;
      setProblem(`${f.name} was not opened. ${e.message}`);
    }
  };
  const inOrder = (ids: string[]) => ids.map((id) => i.deliveries.find((d) => d.id === id)!);
  const fits = useMemo(() => (s.read ? keysThatFit(s.read.deliveries, s.read.made, m) : []), [s.read, m]);
  const decided = useMemo(() => expectations(i, i.deliveries).doubts.length === 0, [i]);
  const wait = observed ? judgeRun({ run: observed, incident: i }) : null;

  return (
    <>
      <header>
        <span className="name">Replay</span>
        <label>
          <span className="unseen">Incident</span>
          <select value={s.name} onChange={(e) => open(sample(e.target.value))}>
            {!s.name && <option value="">{i.title}</option>}
            {Object.entries(SAMPLES).map(([k, x]) => (
              <option key={k} value={k}>
                {x.title}
              </option>
            ))}
          </select>
        </label>
        <button type="button" onClick={() => file.current?.click()}>
          Open a file
        </button>
        <input
          ref={file}
          type="file"
          accept=".json,application/json"
          hidden
          aria-label="Open a case or a run"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) void openFile(f);
          }}
        />
        <button
          type="button"
          onClick={() =>
            open(s.read ? { ...s, labels: [] } : s.name ? sample(s.name) : sample('warehouse'), !!s.read)
          }
        >
          Reset
        </button>
      </header>
      <main>
        {problem && (
          <p className="notice" role="alert">
            {problem}
          </p>
        )}
        <section className={`incident ${outcome.status}`}>
          <p className="about">{i.about}</p>
          <h1 aria-live="polite">
            {wait?.status === 'incomplete' ? `Awaiting verification. ${wait.message}` : sumUp(outcome)}
          </h1>
          <div className="key">
            <span id="key-words">One {m.noun} for each</span>
            <div className="choices" role="group" aria-labelledby="key-words">
              {m.fields
                .filter((f) => f.use === 'candidate')
                .map((f) => (
                  <button
                    key={f.name}
                    type="button"
                    aria-pressed={!observed && key.includes(f.name)}
                    onClick={() => {
                      setAsRead(false);
                      setKey(m.fields.map((x) => x.name).filter((n) => (n === f.name) !== key.includes(n)));
                    }}
                  >
                    {f.label}
                  </button>
                ))}
              {!key.length && !observed && <span>message</span>}
            </div>
            <div className="replay">
              <button
                type="button"
                className="main"
                onClick={() => {
                  if (!playing) setStep(0);
                  setAsRead(false);
                  setPlaying(!playing);
                }}
              >
                {playing ? 'Stop here' : 'Reproduce it'}
              </button>
              <button
                type="button"
                disabled={upTo === 0 || !!observed}
                aria-label="One message back"
                onClick={() => {
                  setPlaying(false);
                  setStep(upTo - 1);
                }}
              >
                Back
              </button>
              <button
                type="button"
                disabled={upTo >= total || !!observed}
                aria-label="One message on"
                onClick={() => {
                  setPlaying(false);
                  setStep(upTo + 1);
                }}
              >
                Next
              </button>
              <span>
                {upTo} of {total} handled
              </span>
            </div>
          </div>
          <Board
            incident={i}
            trial={shown}
            upTo={observed ? total : upTo}
            chosen={row?.request ?? null}
            onChoose={setChosen}
          />
          <p className="origin">
            {observed
              ? `Observed in CRM: run ${observed.run}, read at ${observed.readAt}.`
              : s.read
                ? 'Computed locally from the messages of a run in CRM.'
                : `${s.name ? 'Synthetic scenario' : 'From a file'}, computed locally. Nothing here has run in Zoho.`}{' '}
            {s.read && (
              <button type="button" className="quiet" onClick={() => setAsRead(!asRead)}>
                {asRead ? 'Compute it here' : 'Show what CRM holds'}
              </button>
            )}
            {s.read &&
              fits[0] &&
              ` These records are what one ${m.noun} for each ${keyWords(fits[0], i)} makes.${fits.length > 1 ? ` ${fits.length - 1} longer ${fits.length === 2 ? 'key fits' : 'keys fit'} too: these messages cannot tell them apart.` : ''}`}
          </p>
          {outcome.doubts.map((d) => (
            <p key={d.text} className="notice">
              {d.text}
            </p>
          ))}
          {row && (
            <div className="why" aria-live="polite">
              <h2>
                {isOpen(row, i)
                  ? `${row.name} is not decided`
                  : row.made.length === 0
                    ? `Why ${row.name} has no ${m.noun}`
                    : row.made.length > 1
                      ? `Why ${row.name} has ${row.made.length}`
                      : `${row.name} is right`}
              </h2>
              {explain(row, shown, i, observed ? (fits[0] ?? []) : key).map((x) => (
                <p key={x}>
                  <Tied>{x}</Tied>
                </p>
              ))}
            </div>
          )}
          <Editor incident={i} onChange={change} />
        </section>
        <div className="tabs" role="tablist" aria-label="What next">
          {TABS.map(([id, words], n) => (
            <button
              key={id}
              id={`tab-${id}`}
              type="button"
              role="tab"
              aria-selected={tab === id}
              aria-controls="panel"
              tabIndex={tab === id ? 0 : -1}
              onClick={() => setTab(id)}
              onKeyDown={(e) => {
                const by = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
                if (!by) return;
                const next = TABS[(n + by + TABS.length) % TABS.length]![0];
                setTab(next);
                document.getElementById(`tab-${next}`)?.focus();
              }}
            >
              {words}
            </button>
          ))}
        </div>
        <section id="panel" className="panel" role="tabpanel" aria-labelledby={`tab-${tab}`}>
          {(tab === 'smallest' || tab === 'orders') && !decided && (
            <p>
              Nothing can be called wrong yet. Say under “Change the messages” what each message asks for, or
              correct what does not fit.
            </p>
          )}
          {tab === 'smallest' && decided && (
            <Smallest
              incident={i}
              automation={automation}
              onUse={(ids) => change({ ...i, deliveries: inOrder(ids) })}
            />
          )}
          {tab === 'key' && (
            <RightKey
              incident={i}
              current={key}
              labels={s.labels}
              setLabels={(labels) => setS({ ...s, labels })}
              onUse={(k) => {
                setAsRead(false);
                setKey(k);
              }}
            />
          )}
          {tab === 'orders' && decided && (
            <Orders
              incident={i}
              automation={automation}
              onOpen={(ids) => {
                change({ ...i, deliveries: inOrder(ids) });
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
            />
          )}
          {tab === 'save' && <SaveTest incident={i} current={key} before={s.wrong} />}
        </section>
      </main>
    </>
  );
}
