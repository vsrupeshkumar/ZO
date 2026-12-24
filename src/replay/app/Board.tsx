import { nameOf, valueOf, type Delivery, type Incident } from '../engine/model';
import type { Row, Trial } from '../engine/judge';

export type Mark = 'made' | 'again' | 'repeat' | 'lost' | 'held';
const WORDS: Record<Mark, string> = {
  made: 'Created',
  again: 'Created again',
  repeat: 'Repeat, left out',
  lost: 'Left out',
  held: 'Waiting for a person',
};
const ICON: Record<Mark, string> = {
  made: 'M3 8.5 6.5 12 13 4.5',
  again: 'M3 6h8L8.5 3.5M13 10H5l2.5 2.5',
  repeat: 'M3 8h10',
  lost: 'M4 4l8 8M12 4l-8 8',
  held: 'M8 2a6 6 0 1 1 0 12A6 6 0 0 1 8 2M8 5v3l2 1.5',
};
export const Icon = ({ d }: { d: string }) => (
  <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
    <path
      d={d}
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);
export const TICK = ICON.made;
export const CROSS = ICON.lost;

/** What became of a message: the record it made, or why it made none. */
export function markOf(d: Delivery, row: Row, { ran }: Trial): Mark | null {
  const at = row.made.findIndex((e) => e.from === d.id);
  if (at === 0) return 'made';
  if (at > 0) return 'again';
  if (ran.held.some((h) => h.delivery === d.id)) return 'held';
  if (row.made.length === 0) return 'lost';
  return ran.skipped.some((s) => s.delivery === d.id) || row.from.includes(d.id) ? 'repeat' : null;
}

const clock = (at: string) => at.slice(11, 19);
const date = (day: string | null) =>
  day
    ? new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', {
        day: 'numeric',
        month: 'short',
        timeZone: 'UTC',
      })
    : '';
/** A record made from a message nobody has placed is neither right nor a repeat yet. */
export const isOpen = (r: Row, i: Incident) =>
  r.made.some((e) => e.from !== null && i.requests[e.from] === null);
const state = (r: Row, i: Incident) =>
  isOpen(r, i)
    ? 'unsure'
    : r.made.length === 0
      ? 'missing'
      : r.made.length > 1
        ? 'repeated'
        : r.changed.length
          ? 'changed'
          : 'right';
const STATE = {
  missing: 'Missing',
  repeated: 'Repeated',
  changed: 'Changed',
  right: 'Right',
  unsure: 'Not verified',
} as const;

/** Messages across, in the order they were handled. What was asked for down. A gap is a record nobody got. */
export function Board(p: {
  incident: Incident;
  trial: Trial;
  /** How many messages have been handled so far. */
  upTo: number;
  chosen: string | null;
  onChoose: (request: string) => void;
}) {
  const { incident: i, trial, upTo } = p;
  const m = i.mapping;
  const days = i.deliveries.map((d) =>
    valueOf(d, '', { ...m, fields: [{ name: '', label: '', use: 'candidate', from: 'received day' }] }),
  );
  const undecided = i.deliveries.filter((d) => (i.requests[d.id] ?? null) === null);
  const edge = (n: number) => (n > 0 && days[n] !== days[n - 1] ? ' new-day' : '');
  return (
    <div className="board" tabIndex={0} role="region" aria-label="Messages and what each one made">
      <table>
        <caption className="unseen">
          Each column is a message, in the order handled. Each row is one {m.noun} that was asked for.
        </caption>
        <thead>
          <tr>
            <th scope="col" className="corner">
              Asked for
            </th>
            {i.deliveries.map((d, n) => (
              <th key={d.id} scope="col" className={`msg${edge(n)}${n >= upTo ? ' later' : ''}`}>
                <span className="day">{n === 0 || days[n] !== days[n - 1] ? date(days[n]!) : ' '}</span>
                <span className="time">{clock(d.receivedAt)}</span>
                <span className="what">
                  {d.id}
                  <b>{nameOf(d.fields, m)}</b>
                </span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {trial.outcome.rows.map((r) => {
            const s = state(r, i);
            return (
              <tr key={r.request} className={s} data-chosen={p.chosen === r.request}>
                <th scope="row">
                  <button
                    type="button"
                    onClick={() => p.onChoose(r.request)}
                    aria-expanded={p.chosen === r.request}
                  >
                    <b>{r.name}</b>
                    <span className="state">
                      <Icon
                        d={
                          s === 'right'
                            ? ICON.made
                            : s === 'repeated'
                              ? ICON.again
                              : s === 'unsure'
                                ? ICON.held
                                : ICON.lost
                        }
                      />
                      {STATE[s]}
                    </span>
                  </button>
                </th>
                {i.deliveries.map((d, n) => {
                  const mark = n < upTo && i.requests[d.id] === r.request ? markOf(d, r, trial) : null;
                  return (
                    <td key={d.id} className={edge(n).trim()}>
                      {mark && (
                        <span className={`label ${mark}`}>
                          <Icon d={ICON[mark]} />
                          {WORDS[mark]}
                        </span>
                      )}
                    </td>
                  );
                })}
              </tr>
            );
          })}
          {undecided.length > 0 && (
            <tr className="undecided">
              <th scope="row">Nobody has said</th>
              {i.deliveries.map((d, n) => (
                <td key={d.id} className={edge(n).trim()}>
                  {undecided.includes(d) && (
                    <span className="label held">
                      <Icon d={ICON.held} />
                      {trial.outcome.rows.some((r) => r.made.some((e) => e.from === d.id))
                        ? 'Created. For which request?'
                        : 'For which request?'}
                    </span>
                  )}
                </td>
              ))}
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
