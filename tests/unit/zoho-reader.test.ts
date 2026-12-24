/** Company rules in everyday wording: applied, or sent to a person, and never silently passed over. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { DecisionOnRecord } from '../../src/meko/record';
import { dealSchema } from '../../src/zoho/deal';
import { ruleAtDesk } from '../../src/zoho/desk';
import { readRule, readTerms } from '../../src/zoho/reader';
import { sampleRules } from '../../zoho/sample-data/read';

interface Wording {
  rule: string;
  breaks: Record<string, number>;
  fits: Record<string, number>;
  role?: string;
}
const file = resolve(import.meta.dirname, '../../zoho/sample-data/wordings.json');
const sets = JSON.parse(readFileSync(file, 'utf8')) as { first: Wording[]; fresh: Wording[] };

const NOW = new Date('2026-12-24T00:00:00Z');
const at = (deal: object, ...texts: string[]) => {
  const rules = texts.map((text, i): DecisionOnRecord => ({ id: `R${i + 1}`, text, source: 'manual' }));
  return ruleAtDesk({ deal: dealSchema.parse({ currency: 'USD', ...deal }) }, rules, NOW);
};

describe('a rule in everyday wording', () => {
  it.each([
    ['first', 23, 1],
    ['fresh', 22, 4],
  ] as const)('%s set: %i applied, %i sent to a person, none passed over', async (set, applied, person) => {
    const count = { applied: 0, person: 0 };
    for (const w of sets[set]) {
      const broken = (await at(w.breaks, w.rule)).action;
      const fits = (await at(w.fits, w.rule)).action;
      const approved = w.role ? (await at({ ...w.breaks, approvals: [w.role] }, w.rule)).action : 'allow';
      expect(broken, w.rule).not.toBe('allow');
      expect([fits, approved], w.rule).not.toContain('block');
      count[broken === 'block' && fits === 'allow' && approved === 'allow' ? 'applied' : 'person']++;
    }
    expect(count).toEqual({ applied, person });
  });

  it('is right on and beside every limit, for every term', async () => {
    const terms = [
      ['discountPercent', 'Discounts', (n: number) => `${n}%`, 20],
      ['refundAmount', 'Refunds', (n: number) => `$${n}`, 1000],
      ['paymentTermsDays', 'Payment terms', (n: number) => `${n} days`, 60],
      ['contractMonths', 'Contracts', (n: number) => `${n} months`, 24],
      ['amount', 'Deals', (n: number) => `$${n}`, 5000],
    ] as const;
    const bounds = [
      [(v: string) => `over ${v}`, (d: number, x: number) => d > x],
      [(v: string) => `of ${v} or more`, (d: number, x: number) => d >= x],
      [(v: string) => `under ${v}`, (d: number, x: number) => d < x],
      [(v: string) => `of ${v} or less`, (d: number, x: number) => d <= x],
    ] as const;
    for (const [field, subject, say, x] of terms)
      for (const [phrase, breaks] of bounds)
        for (const end of ['are not allowed', 'must be approved by the legal team'])
          for (const d of [x / 2, x - 1, x, x + 1, x * 2]) {
            const text = `${subject} ${phrase(say(x))} ${end}.`;
            const { action } = await at({ [field]: d }, text);
            expect(action, `${d}: ${text}`).toBe(breaks(d, x) ? 'block' : 'allow');
          }
  });

  it('leaves the sample rules in their own words', () => {
    for (const r of sampleRules()) expect(readRule(r.text)?.text ?? r.text).toBe(r.text);
  });

  it('reads nothing into a sentence it does not know whole', () => {
    for (const text of [
      'Discounts above 40% are allowed.',
      'Discounts over 20% are not prohibited.',
      'Discounts over 20% are never prohibited.',
      'Discounts over 20% need no approval.',
      'Discounts over 20% need prior written approval.',
      'Discounts over 20% must be approved by the CFO or the CEO.',
      'No discounts above 40% without approval.',
      'Contracts must not be more than 24 months in Germany.',
      'Refunds over 10% are prohibited.',
      'Refunds above 1000 are prohibited.',
      'No discounts above 40%. Ask Sam.',
    ])
      expect(readRule(text), text).toBeNull();
  });

  it('quotes the rule as the company wrote it', async () => {
    const r = await at({ discountPercent: 45 }, 'No discounts above 40%.');
    expect(r.message).toContain('Rule R1 says “No discounts above 40%.”');
  });
});

describe('what the desk cannot settle goes to a person', () => {
  it('a rule that holds only sometimes, and only for the deals it may touch', async () => {
    const text = 'Discounts over 20% are not allowed for new customers.';
    const r = await at({ discountPercent: 30 }, text);
    expect(r).toMatchObject({ action: 'ask', unapplied: ['R1'] });
    expect(r.message).toContain(text);
    expect((await at({ paymentTermsDays: 30 }, text)).action).toBe('allow');
  });

  it('does not hide a rule that is broken', async () => {
    const odd = 'Discounts are not allowed for new customers.';
    expect((await at({ discountPercent: 45 }, odd, 'No discounts above 40%.')).action).toBe('block');
  });

  it('a note no rule settles', async () => {
    const deal = { discountPercent: 5, notes: 'We will waive the setup fee' };
    const r = await at(deal, 'No discounts above 40%.');
    expect(r.action).toBe('ask');
    expect(r.message).toContain('waive the setup fee');
  });
});

describe('a short question', () => {
  it('is read as the terms of a deal', async () => {
    expect(readTerms('30% off, net 90')).toEqual({ discountPercent: 30, paymentTermsDays: 90 });
    expect(readTerms('Can I offer a 30% discount and a 36 month contract?')).toEqual({
      discountPercent: 30,
      contractMonths: 36,
    });
    expect(readTerms('deal of $1,500,000, net 60')).toEqual({
      amount: 1_500_000,
      currency: 'USD',
      paymentTermsDays: 60,
    });
    const r = await ruleAtDesk({ plan: '30% off, net 90' }, sampleRules(), NOW);
    expect(r.result.conflicts.map((c) => c.decisionEvidenceId).sort()).toEqual(['RULE-102', 'RULE-105']);
  });

  it('is not guessed at, and cannot approve itself', () => {
    for (const text of [
      '30% off for Acme',
      '10% off, 45% off',
      '30% off or 20% off',
      '30% off, approved by the sales director',
      '€5 refund, $900 deal',
    ])
      expect(readTerms(text), text).toBeNull();
  });
});
