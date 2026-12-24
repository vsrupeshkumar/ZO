/**
 * Company rules as people write them, read into the one wording the engine
 * applies: "No discounts above 40%." becomes "Discounts above 40% are
 * prohibited." It reads a whole sentence or none of it. A rule with a condition
 * it does not know ("for new customers", "unless the CFO agrees") stays as it
 * was written, and the desk sends the deals it touches to a person.
 *
 * It reads a short question the same way: "30% off, net 90" is a deal.
 * Browser-safe.
 */
import type { DecisionOnRecord } from '../meko/record';
import { SIGN, figure, money, type Deal, type Term } from './deal';

type Bound = 'over' | 'from' | 'under' | 'upto';

export interface RuleRead {
  term: Term;
  bound: Bound;
  value: number;
  currency: string;
  /** Null for a ban, else the role that must approve. */
  role: string | null;
  /** The rule in the engine's wording. */
  text: string;
}

const TERM: Record<Term, string> = {
  discount: String.raw`(?:price |sales )?discounts?`,
  refund: String.raw`refunds?`,
  paymentTerms: String.raw`(?:payment|credit) (?:terms?|periods?)`,
  contractTerm: String.raw`contracts?(?: (?:terms?|lengths?|periods?|durations?))?`,
  amount: String.raw`deals?(?: (?:values?|sizes?|amounts?))?`,
};
const TERMS = Object.keys(TERM) as Term[];
const SUBJECT: Record<Term, string> = {
  discount: 'Discounts',
  refund: 'Refunds',
  paymentTerms: 'Payment terms',
  contractTerm: 'Contract terms',
  amount: 'Deals',
};

const VALUE = String.raw`(?:[$€£₹]|(?:usd|eur|gbp|inr) )? ?\d[\d,]*(?:\.\d+)? ?(?:%|percent\b|days?\b|months?\b|years?\b|(?:k|m|thousand|million|lakhs?|crores?)\b)?(?: (?:usd|eur|gbp|inr|dollars|euros|pounds|rupees)\b)?`;
const OVER = String.raw`(?:over|above|beyond|exceeding|in excess of|(?:more|greater|longer|larger|higher|bigger) than)`;
const UNDER = String.raw`(?:under|below|(?:less|shorter|smaller|lower|fewer) than)`;
const MORE = String.raw`(?:or|and) (?:more|above|over|higher|longer|larger|greater|up)`;
const LESS = String.raw`(?:or|and) (?:less|below|under|lower|shorter|fewer)`;

/** "over 20%", "of 20% or more", "of at least 20%". */
const boundOf = (s: string): { bound: Bound; value: string } | null => {
  const lead = String.raw`^(?:of |worth |for |with |valued at )?`;
  const forms: Array<[Bound, string]> = [
    ['over', String.raw`${OVER} (?<v>${VALUE})$`],
    ['under', String.raw`${UNDER} (?<v>${VALUE})$`],
    ['from', String.raw`(?<v>${VALUE}) ${MORE}$`],
    ['upto', String.raw`(?<v>${VALUE}) ${LESS}$`],
    ['from', String.raw`(?:at least|a minimum of) (?<v>${VALUE})$`],
    ['upto', String.raw`(?:up to|at most) (?<v>${VALUE})$`],
  ];
  for (const [bound, re] of forms) {
    const m = s.match(new RegExp(lead + re, 'i'));
    if (m) return { bound, value: m.groups!.v! };
  }
  return null;
};

const SCALE: Record<string, number> = { k: 1e3, t: 1e3, m: 1e6, l: 1e5, c: 1e7 };
const CODE: Record<string, string> = {
  $: 'USD', '€': 'EUR', '£': 'GBP', '₹': 'INR', dollars: 'USD', euros: 'EUR', pounds: 'GBP', rupees: 'INR',
}; // prettier-ignore

/** A figure in the unit its term is counted in, or null when the unit belongs to something else. */
function valueFor(term: Term, raw: string): { value: number; currency: string } | null {
  const s = raw.trim().toLowerCase();
  const n = Number(s.match(/\d[\d,]*(?:\.\d+)?/)![0].replace(/,/g, ''));
  const mark = s.match(/[$€£₹]|\b(?:usd|eur|gbp|inr|dollars|euros|pounds|rupees)\b/)?.[0];
  const unit = s.match(/%|percent|days?|months?|years?/)?.[0];
  const scale = s.match(/\d ?(k|m|thousand|million|lakhs?|crores?)\b/)?.[1];
  if (!(n > 0)) return null;
  if (term === 'amount' || term === 'refund')
    return mark && !unit
      ? { value: n * (scale ? SCALE[scale[0]!]! : 1), currency: CODE[mark] ?? mark.toUpperCase() }
      : null;
  if (mark || scale || !unit) return null;
  if (term === 'discount') return /%|percent/.test(unit) ? { value: n, currency: '' } : null;
  if (term === 'paymentTerms') return unit.startsWith('day') ? { value: n, currency: '' } : null;
  if (unit.startsWith('month')) return { value: n, currency: '' };
  return unit.startsWith('year') ? { value: n * 12, currency: '' } : null;
}

/** Words that would make a "role" carry a condition or a second approver. */
const NOT_A_ROLE =
  /\b(?:and|or|if|unless|except|when|before|after|for|in|within|with|without|by|from|to|any|all|prior|written|explicit|additional|special|further|extra|formal|their|our|your|same|no)\b/i;
const roleOf = (s: string): string | null => {
  const r = s
    .trim()
    .replace(/^the /i, '')
    .replace(/['’]s$/i, '');
  return /^[\p{L}][\p{L}\p{N} &-]{1,59}$/u.test(r) && r.split(' ').length <= 5 && !NOT_A_ROLE.test(r)
    ? r
    : null;
};

const ANY = String.raw`(?:any |all |every |each |an? )?`;
const MUST = String.raw`(?:must|has to|have to)`;
const NEVER = String.raw`(?:must not|may not|can ?not|can't|shall not|must never|may never|can never)`;
const APPROVE = String.raw`(?:approve|authori[sz]e|sign off(?: on)?)`;
const APPROVED = String.raw`(?:approved|authori[sz]ed|signed off)`;
const APPROVAL = String.raw`(?:approval|sign-?off|authori[sz]ation)`;
const BANNED = String.raw`(?:are|is) (?:strictly )?(?:never (?:allowed|permitted|accepted)|not (?:allowed|permitted|accepted)|allowed|permitted|prohibited|forbidden|banned)`;
const GIVE = String.raw`(?:offer|give|grant|accept|agree to|agree|approve|sign|make|issue|allow)`;
const LONG = String.raw`(?:exceed|(?:be|run|go|last) (?:for )?${OVER}|go (?:over|above|beyond))`;
const SHORT = String.raw`(?:be|run|last) (?:for )?${UNDER}`;

/** Sentences about "<term> <bound>": who must approve it, or that it is banned. `S` is that phrase. */
const ABOUT: Array<{ re: string; ban: boolean }> = [
  { ban: false, re: String.raw`^${ANY}(?<S>.+?) (?:needs?|requires?|${MUST} have) (?:the |an? )?${APPROVAL} (?:from|by|of) (?<R>.+)$` },
  { ban: false, re: String.raw`^${ANY}(?<S>.+?) (?:needs?|requires?|${MUST} have) (?<R>.+?) ${APPROVAL}$` },
  { ban: false, re: String.raw`^${ANY}(?<S>.+?) ${MUST} be ${APPROVED} by (?<R>.+)$` },
  { ban: false, re: String.raw`^${ANY}(?<S>.+?) ${MUST} go to (?<R>.+?) for ${APPROVAL}$` },
  { ban: false, re: String.raw`^(?<R>.+?) ${MUST} ${APPROVE} ${ANY}(?<S>.+)$` },
  { ban: true, re: String.raw`^${ANY}(?<S>.+?) (?<B>${BANNED})$` },
  { ban: true, re: String.raw`^${ANY}(?<S>.+?) ${NEVER} be (?:offered|given|accepted|granted|approved|made|signed|issued)$` },
  { ban: true, re: String.raw`^(?:we )?(?:never|do not|don't) ${GIVE} ${ANY}(?<S>.+)$` },
  { ban: true, re: String.raw`^(?:we|(?:sales )?reps|agents|nobody) ${NEVER} ${GIVE} ${ANY}(?<S>.+)$` },
  { ban: true, re: String.raw`^no (?<S>.+)$` },
]; // prettier-ignore

const write = (term: Term, bound: Bound, value: number, currency: string, role: string | null): string => {
  const v =
    term === 'discount' ? `${figure(value)}%`
    : term === 'paymentTerms' ? `${figure(value)} days`
    : term === 'contractTerm' ? `${figure(value)} months`
    : money(value, currency); // prettier-ignore
  const timed = term === 'paymentTerms' || term === 'contractTerm' ? 'of ' : '';
  const over = timed ? 'of more than' : 'above';
  const phrase =
    bound === 'over' ? `${over} ${v}`
    : bound === 'under' ? `${timed ? 'of less than' : 'below'} ${v}`
    : bound === 'from' ? `${timed ? `of at least ${v}` : `of ${v} or more`}`
    : `${timed ? `of at most ${v}` : `of ${v} or less`}`; // prettier-ignore
  return `${SUBJECT[term]} ${phrase} ${role ? `must be approved by the ${role}` : 'are prohibited'}.`;
};

const read = (term: Term, bound: Bound, raw: string, role: string | null): RuleRead | null => {
  const v = valueFor(term, raw);
  if (!v || (v.currency && !SIGN[v.currency])) return null;
  return { term, bound, ...v, role, text: write(term, bound, v.value, v.currency, role) };
};

/** "discounts over 20%", "more than 20% off", "more than a 20% discount". */
function subjectOf(s: string): { term: Term; bound: Bound; value: string } | null {
  const off = s.match(new RegExp(String.raw`^(${OVER}) (?:an? )?(${VALUE}) (?:off|discounts?)$`, 'i'));
  if (off) return { term: 'discount', bound: 'over', value: off[2]! };
  for (const term of TERMS) {
    const m = s.match(new RegExp(String.raw`^${TERM[term]} (.+)$`, 'i'));
    const b = m && boundOf(m[1]!);
    if (b) return { term, ...b };
  }
  return null;
}

/** A rule in the engine's wording, or null when any part of the sentence is not understood. */
export function readRule(text: string): RuleRead | null {
  const s = text.trim().replace(/[.!]$/, '').replace(/[’]/g, "'").replace(/\s+/g, ' ');
  if (/[.!?;]\s/.test(s) || s.length > 300) return null;
  const is = (re: string) => s.match(new RegExp(re, 'i'));

  // A limit stated on the term itself.
  for (const term of TERMS) {
    const T = `${ANY}${TERM[term]}`;
    const limits: Array<[Bound, string]> = [
      ['over', String.raw`^(?:the |our )?(?:maximum|max\.?|highest|largest|longest) ${TERM[term]}(?: (?:we (?:offer|allow|accept|give)|allowed|permitted))?(?: is|:) (?<v>${VALUE})$`],
      ['under', String.raw`^(?:the |our )?(?:minimum|min\.?|lowest|smallest|shortest) ${TERM[term]}(?: (?:we (?:offer|allow|accept|sign)|allowed|permitted))?(?: is|:) (?<v>${VALUE})$`],
      ['over', String.raw`^${T} ${NEVER} ${LONG} (?<v>${VALUE})$`],
      ['under', String.raw`^${T} ${NEVER} ${SHORT} (?<v>${VALUE})$`],
      ['over', String.raw`^${T} (?:must|may|can) be (?:at most|no (?:more|longer|higher|greater|larger) than|up to) (?<v>${VALUE})$`],
      ['under', String.raw`^${T} must be (?:for )?(?:at least|no (?:less|shorter|lower|smaller) than) (?<v>${VALUE})$`],
      ['over', String.raw`^${T} (?:are|is) (?:capped at|limited to) (?<v>${VALUE})$`],
    ]; // prettier-ignore
    for (const [bound, re] of limits) {
      const m = is(re);
      if (m) return read(term, bound, m.groups!.v!, null);
    }
  }
  const pay =
    is(String.raw`^(?:the )?customers? must pay (?:within|in) (?<v>${VALUE})$`) ??
    is(String.raw`^payment is due (?:within|in) (?<v>${VALUE})$`);
  if (pay) return read('paymentTerms', 'over', pay.groups!.v!, null);
  const refund = is(String.raw`^(?:we )?(?:never|do not|don't) refund ${OVER} (?<v>${VALUE})$`);
  if (refund) return read('refund', 'over', refund.groups!.v!, null);
  const ask = is(String.raw`^get (?<R>.+?) ${APPROVAL} before (?:offering|giving|granting|accepting|signing) ${ANY}(?<S>.+)$`); // prettier-ignore

  for (const { re, ban } of [...(ask ? [{ re: ask, ban: false }] : []), ...ABOUT]) {
    const m = typeof re === 'string' ? is(re) : re;
    if (!m) continue;
    // "Discounts above 40% are allowed" is not a ban.
    if (m.groups!.B && /(?:are|is) (?:strictly )?(?:allowed|permitted)$/i.test(m.groups!.B)) continue;
    const subject = subjectOf(m.groups!.S!);
    if (!subject) continue;
    const role = ban ? null : roleOf(m.groups!.R!);
    if (!ban && !role) continue;
    return read(subject.term, subject.bound, subject.value, role);
  }
  return null;
}

const FIELD = {
  discount: 'discountPercent',
  refund: 'refundAmount',
  paymentTerms: 'paymentTermsDays',
  contractTerm: 'contractMonths',
  amount: 'amount',
} as const satisfies Record<Term, keyof Deal>;

/** Whether the deal breaks the rule by plain arithmetic. A second look at what the engine lets through. */
export function breaks(d: Deal, r: RuleRead): boolean {
  const n = d[FIELD[r.term]];
  if (n === undefined) return false;
  if (r.currency && r.currency !== d.currency?.toUpperCase()) return false;
  if (r.role && d.approvals.some((a) => a.toLowerCase() === r.role!.toLowerCase())) return false;
  return { over: n > r.value, from: n >= r.value, under: n < r.value, upto: n <= r.value }[r.bound];
}

/** The rule as the engine is given it. What cannot be read stays as written. */
export const restated = (d: DecisionOnRecord): DecisionOnRecord => {
  const r = readRule(d.text);
  return r ? { ...d, text: r.text } : d;
};

const TALKS_OF: Record<Term, RegExp> = {
  discount: /\bdiscount|%\s*off\b|\bpercent off\b/i,
  refund: /\brefund/i,
  paymentTerms: /\b(?:payment|credit) (?:term|period|is due)|\bpay (?:within|in)\b|\bnet \d/i,
  contractTerm: /\bcontracts?\b/i,
  amount: /\b(?:deal|order)s?\b/i,
};
const LIMITS =
  /\d|\b(?:approv|allow|permit|prohibit|forbid|forbidden|ban|sign.?off|never|cannot|must not|may not|no)/i;

/** What a rule the desk could not read seems to be about, so that a deal it may touch goes to a person. */
export const mayTouch = (text: string): Term[] =>
  LIMITS.test(text) ? TERMS.filter((t) => TALKS_OF[t].test(text)) : [];

const CONDITION = /\b(?:for|unless|except|if|when|until|without|in|during|only|other than)\b/i;

/** A rule about a term of a deal that holds only sometimes. The desk cannot tell when, so it never applies it. */
export const holdsSometimes = (text: string): boolean =>
  !readRule(text) && mayTouch(text).length > 0 && CONDITION.test(text);

/** "30% off, net 90, 36 month contract" as the terms of a deal, or null unless every part is one. */
export function readTerms(text: string): Record<string, number | string> | null {
  const parts = text
    .trim()
    .replace(/[.?!]$/, '')
    .replace(/^(?:can (?:i|we) (?:offer|give|do)|is|what about|ok to (?:offer|give)) /i, '')
    .replace(/ (?:ok|okay|allowed)$/i, '')
    .split(/\s*(?:;|,(?!\d{3})|\+|\band\b|\bwith\b)\s*/i)
    .filter(Boolean);
  const out: Record<string, number | string> = {};
  const forms: Array<[Term, string, string]> = [
    ['discount', 'discountPercent', String.raw`^(?:an? )?(?<v>${VALUE}) (?:off|discount)$`],
    ['discount', 'discountPercent', String.raw`^(?:an? )?discount of (?<v>${VALUE})$`],
    ['refund', 'refundAmount', String.raw`^(?:an? )?refund of (?<v>${VALUE})$`],
    ['refund', 'refundAmount', String.raw`^(?:an? )?(?<v>${VALUE}) refund$`],
    ['paymentTerms', 'paymentTermsDays', String.raw`^(?:payment terms of )(?<v>${VALUE})$`],
    ['paymentTerms', 'paymentTermsDays', String.raw`^net (?<v>\d{1,3})(?: days)?$`],
    ['paymentTerms', 'paymentTermsDays', String.raw`^(?<v>${VALUE}) (?:to pay|payment terms)$`],
    ['contractTerm', 'contractMonths', String.raw`^(?:an? )?(?<v>\d+[ -](?:months?|years?)) contract$`],
    ['contractTerm', 'contractMonths', String.raw`^(?:an? )?contract (?:of|for) (?<v>${VALUE})$`],
    ['amount', 'amount', String.raw`^(?:an? )?deal (?:of|worth) (?<v>${VALUE})$`],
    ['amount', 'amount', String.raw`^(?:an? )?(?<v>${VALUE}) deal$`],
  ];
  for (const part of parts) {
    let found = false;
    for (const [term, field, re] of forms) {
      const m = part.match(new RegExp(re, 'i'));
      if (!m) continue;
      const raw = m.groups!.v!.replace('-', ' ');
      const v = valueFor(term, /^\d+$/.test(raw) && term === 'paymentTerms' ? `${raw} days` : raw);
      // The same term twice, or two currencies, is a question for a person to word again.
      if (!v || field in out || (v.currency && out.currency && out.currency !== v.currency)) return null;
      out[field] = v.value;
      if (v.currency) out.currency = v.currency;
      found = true;
      break;
    }
    if (!found) return null;
  }
  return Object.keys(out).length ? out : null;
}
