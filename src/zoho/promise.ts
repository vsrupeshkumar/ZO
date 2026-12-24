/**
 * What was promised and what was approved, each tied to exact terms.
 *
 * An approval is for the terms a person saw. Its seal is a digest of those
 * terms and of the deal's name, so changing 30% to 45% afterwards leaves an
 * approval that no longer fits. A promise is what the website bot told a
 * customer it may have; a deal that gives less is caught.
 */
import { createHash } from 'node:crypto';
import { dealSchema, figure, money, termsOf, type Deal } from './deal';
import { readTerms } from './reader';

/** How long a customer can hold the company to what the bot said. */
export const PROMISE_DAYS = 30;

const digest = (parts: unknown[]) =>
  createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 24);
const tidy = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();

/** People are compared by digest, so a ruling does not keep an address. */
export const personKey = (email: string) => `pe_${digest([tidy(email)])}`;
export const dealKey = (name: string) => (name.trim() ? `dk_${digest([tidy(name)])}` : '');

/** The deal's terms and its name. Approvals are left out: they are what the seal is for. */
export const sealOf = (d: Deal, name: string) =>
  `sl_${digest([
    dealKey(name),
    d.amount ?? 0,
    d.amount || d.refundAmount ? (d.currency ?? '').toUpperCase() : '',
    d.discountPercent ?? 0,
    d.refundAmount ?? 0,
    d.paymentTermsDays ?? 0,
    d.contractMonths ?? 0,
    tidy(d.notes),
  ])}`;

export const inWords = (d: Deal) =>
  termsOf(d)
    .map((t) => t.subject)
    .join('; ');

export const promiseId = (conversation: string, d: Deal) =>
  `pr_${digest([conversation, sealOf(d, '')]).slice(0, 12)}`;

/** What a visitor asked for, or null when it is not plainly the terms of a deal. */
export function askedFor(text: string): Deal | null {
  const plain = text
    .trim()
    .replace(/^(?:hi|hello|hey)(?: there)?[,.! ]+/i, '')
    .replace(
      /^(?:(?:can|could|may) (?:i|we) (?:please )?(?:get|have)|(?:can|could|will) you (?:please )?(?:give|offer) (?:me|us)|(?:i|we)(?:'d| would) like|do you (?:offer|give)|give (?:me|us)) /i,
      '',
    )
    .replace(/,? please(?=[.?!]?$)/i, '');
  const r = dealSchema.safeParse(readTerms(plain));
  return r.success ? r.data : null;
}

/**
 * Whether every term is within what the company lets the bot offer. Only terms
 * where less is safer can be on offer; anything else is for a person.
 */
export function withinOffer(d: Deal, offer: Deal): boolean {
  if (d.amount || d.contractMonths || d.notes) return false;
  const fits = (asked: number | undefined, most: number | undefined) =>
    asked === undefined || (most !== undefined && asked <= most);
  if (d.refundAmount && d.currency?.toUpperCase() !== offer.currency?.toUpperCase()) return false;
  return (
    fits(d.discountPercent, offer.discountPercent) &&
    fits(d.refundAmount, offer.refundAmount) &&
    fits(d.paymentTermsDays, offer.paymentTermsDays)
  );
}

/** The company's setting, such as "10% off, net 30". One that cannot be read must not turn into some other offer. */
export function offerFrom(setting: string | undefined): Deal | null {
  if (!setting?.trim()) return null;
  const r = dealSchema.safeParse(readTerms(setting));
  if (!r.success || !withinOffer(r.data, r.data))
    throw new Error('DESK_OFFERS cannot be read. Write it like "10% off, net 30".');
  return r.data;
}

/** An offer the way a customer would hear it. */
export const toCustomer = (d: Deal) =>
  [
    d.discountPercent ? `${figure(d.discountPercent)}% off` : '',
    d.refundAmount ? `a refund of ${money(d.refundAmount, d.currency)}` : '',
    d.paymentTermsDays ? `${figure(d.paymentTermsDays)} days to pay` : '',
  ]
    .filter(Boolean)
    .join(' and ');

/** Where a deal gives the customer less than they were promised. */
export function shortOf(promised: Deal, d: Deal): string[] {
  const out: string[] = [];
  const less = (a = 0, b = 0) => b < a;
  if (less(promised.discountPercent, d.discountPercent))
    out.push(`${figure(promised.discountPercent!)}% off was promised, the deal has ${figure(d.discountPercent ?? 0)}%`); // prettier-ignore
  if (promised.refundAmount) {
    const same = d.currency?.toUpperCase() === promised.currency?.toUpperCase();
    if (!same || less(promised.refundAmount, d.refundAmount))
      out.push(`a refund of ${money(promised.refundAmount, promised.currency)} was promised, the deal has ${d.refundAmount ? money(d.refundAmount, d.currency) : 'none'}`); // prettier-ignore
  }
  if (less(promised.paymentTermsDays, d.paymentTermsDays))
    out.push(`${figure(promised.paymentTermsDays!)} days to pay were promised, the deal ${d.paymentTermsDays ? `has ${figure(d.paymentTermsDays)}` : 'does not say'}`); // prettier-ignore
  return out;
}
