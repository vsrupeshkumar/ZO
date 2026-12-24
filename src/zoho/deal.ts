/**
 * What a CRM deal does, as sentences the engine can hold against the record.
 *
 * A CRM record is fields; a decision is a sentence. Each term of a deal has one
 * plain way to be said, so the same deal always reads the same and comes to the
 * same receipt. Browser-safe.
 */
import { z } from 'zod';

/** CRM and Deluge send an empty field as "", null or 0, and a number as text or as a number. */
const blank = (v: unknown) => (v === '' || v === null ? undefined : v);
const number = (max: number) =>
  z.preprocess((v) => {
    const x = blank(v);
    const n = typeof x === 'string' ? Number(x.replace(/,/g, '')) : x;
    return n === 0 ? undefined : n;
  }, z.number().finite().positive().max(max).optional());

/** A role such as "sales director". Words only, so an approver cannot carry a sentence of its own. */
const ROLE = /^[\p{L}][\p{L}\p{N} &-]{1,59}$/u;
const roles = z.preprocess(
  (v) => {
    const x = blank(v);
    const list = typeof x === 'string' ? x.split(/[;,]/) : x;
    return Array.isArray(list)
      ? list.map((r) => (typeof r === 'string' ? r.trim() : r)).filter(Boolean)
      : list;
  },
  z.array(z.string().regex(ROLE, 'an approver is a role in plain words')).max(8).default([]),
);

export const dealSchema = z
  .object({
    amount: number(1e12),
    /** Needed as soon as there is money in the deal: a guessed currency would be held against the wrong rule. */
    currency: z.preprocess(
      blank,
      z
        .string()
        .regex(/^[A-Za-z]{3}$/, 'a three-letter currency code')
        .optional(),
    ),
    discountPercent: number(100),
    refundAmount: number(1e12),
    paymentTermsDays: number(3650),
    contractMonths: number(600),
    /** The roles whose approval is on the record: "sales director; legal team". */
    approvals: roles,
    /** What the person or the agent wrote. Every sentence is checked as it stands. */
    notes: z.preprocess(blank, z.string().max(2000).default('')),
  })
  .strict()
  .refine((d) => d.currency || !(d.amount || d.refundAmount), {
    path: ['currency'],
    message: 'say which currency the amounts are in',
  });
export type Deal = z.output<typeof dealSchema>;

/** Currencies the engine tells apart. Any other is written out, and the engine then leaves it to a person. */
export const SIGN: Readonly<Record<string, string>> = { USD: '$', EUR: '€', GBP: '£', INR: '₹' };
export const figure = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 2 });
export const money = (n: number, currency = '') => {
  const code = currency.toUpperCase();
  return SIGN[code] ? `${SIGN[code]}${figure(n)}` : `${code} ${figure(n)}`;
};

export type Term = 'amount' | 'discount' | 'refund' | 'paymentTerms' | 'contractTerm';

/** The deal's terms, each as the subject of a sentence: "Discounts of 30%". */
export function termsOf(d: Deal): Array<{ term: Term; subject: string }> {
  const out: Array<{ term: Term; subject: string }> = [];
  if (d.amount) out.push({ term: 'amount', subject: `Deals of ${money(d.amount, d.currency)}` });
  if (d.discountPercent)
    out.push({ term: 'discount', subject: `Discounts of ${figure(d.discountPercent)}%` });
  if (d.refundAmount)
    out.push({ term: 'refund', subject: `Refunds of ${money(d.refundAmount, d.currency)}` });
  if (d.paymentTermsDays)
    out.push({ term: 'paymentTerms', subject: `Payment terms of ${figure(d.paymentTermsDays)} days` });
  if (d.contractMonths)
    out.push({ term: 'contractTerm', subject: `Contract terms of ${figure(d.contractMonths)} months` });
  return out;
}

/** A term going ahead at all, with nobody's approval, or with one role's. */
export const allowed = (subject: string) => `${subject} are allowed.`;
export const unapproved = (subject: string) => `${subject} do not require approval.`;
export const approvedBy = (subject: string, role: string) => `${subject} must be approved by the ${role}.`;
