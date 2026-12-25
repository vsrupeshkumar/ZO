/**
 * An incident: messages that arrived, what the owner of the business says they
 * asked for, and which fields an automation could tell them apart by.
 *
 * What the owner says is kept apart from the messages. No automation is ever
 * handed it, so an automation cannot be right by reading the answer.
 */
export interface Delivery {
  /** The transport's own id. A message sent twice gets a new one. */
  id: string;
  /** With its offset: 2027-01-13T00:00:03+05:30. */
  receivedAt: string;
  /** The message this one repeats, when the transport knows. It cannot be handled before that one. */
  after?: string | undefined;
  fields: Record<string, string | null>;
}

export interface Field {
  name: string;
  label: string;
  /** Whether it may be used to tell requests apart. If not, `why` says so. */
  use: 'candidate' | 'excluded';
  why?: string | undefined;
  /** Worked out from when the message came in, not sent with it. */
  from?: 'received day' | undefined;
}

export interface Mapping {
  /** What each request should produce, in one word: "dispatch". */
  noun: string;
  nouns: string;
  timeZone: string;
  /** Always part of the key, and never up for question: whose numbers these are. */
  scope: string[];
  /** The fields a person names a request by. Used to line up what was made with what was asked for. */
  identity: string[];
  /** Fields that must arrive unchanged on the record that is made. */
  payload: string[];
  fields: Field[];
}

export interface Incident {
  title: string;
  about: string;
  mapping: Mapping;
  /** In the order they were handled. */
  deliveries: Delivery[];
  /** The owner's word: which request each message is for. Null while the owner has not said. */
  requests: Record<string, string | null>;
}

const days = new Map<string, Intl.DateTimeFormat>();
/** The calendar day it was in that time zone, whatever this machine is set to. */
export function dayIn(timeZone: string, at: string): string | null {
  const ms = Date.parse(at);
  if (Number.isNaN(ms)) return null;
  let f = days.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
    days.set(timeZone, f);
  }
  return f.format(ms);
}

/**
 * Spaces around a value and the way an accent is encoded make no difference.
 * Everything else does: "01" is not "1", and "a" is not "A". Blank is missing.
 */
export const normal = (v: string | null | undefined): string | null => {
  const s = (v ?? '').normalize('NFC').trim();
  return s === '' ? null : s;
};

export function valueOf(d: Delivery, field: string, m: Mapping): string | null {
  const f = m.fields.find((x) => x.name === field);
  return f?.from === 'received day' ? dayIn(m.timeZone, d.receivedAt) : normal(d.fields[field]);
}

/** Names and values together, so that "a|b" + "c" and "a" + "b|c" are never the same key. */
export const keyOf = (pairs: readonly (readonly [string, string | null])[]): string => JSON.stringify(pairs);

export const identityOf = (d: Delivery, m: Mapping): string =>
  keyOf([...m.scope, ...m.identity].map((f) => [f, valueOf(d, f, m)]));

export const labelOf = (m: Mapping, field: string): string =>
  m.fields.find((f) => f.name === field)?.label ?? field;

/** "O-41 / 01", the way a person says it. */
export const nameOf = (values: Record<string, string | null>, m: Mapping): string =>
  m.identity.map((f) => values[f] ?? '(blank)').join(' / ');
