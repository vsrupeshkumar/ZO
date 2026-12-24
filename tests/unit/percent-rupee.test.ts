/** Percentages with "or more", point percentages, and Indian rupees: what a deal desk's rules are written in. */
import { describe, expect, it } from 'vitest';
import { extractCondition, parseAmount } from '../../src/core/conditions';
import { rule } from './ruleText';

const DISCOUNT = 'Discounts of 20% or more must be approved by the sales director.';
const EXPORT = 'Export deals of ₹5 lakh or more must be approved by the finance controller.';

describe('percentages', () => {
  it('reads a bound with the percent sign inside it', () => {
    expect(extractCondition('Discounts of 20% or more')?.condition).toMatchObject({
      op: '>=',
      value: 20,
      unit: '%',
    });
    expect(extractCondition('Discounts of 20 percent or less')?.condition).toMatchObject({
      op: '<=',
      value: 20,
    });
  });

  it('stops a discount that skips the approval, on and above the line only', async () => {
    for (const n of ['20%', '30%', '30 percent'])
      expect((await rule(`Discounts of ${n} do not require approval.`, DISCOUNT)).verdict, n).toBe('STOP');
    for (const n of ['19%', '19.5%'])
      expect((await rule(`Discounts of ${n} do not require approval.`, DISCOUNT)).verdict, n).toBe(
        'UNCHECKED',
      );
  });

  it('is clear with the right approval, and never with another one', async () => {
    expect((await rule('Discounts of 30% must be approved by the sales director.', DISCOUNT)).verdict).toBe(
      'CLEAR',
    );
    expect((await rule('Discounts of 30% must be approved by the legal team.', DISCOUNT)).verdict).not.toBe(
      'CLEAR',
    );
  });

  it('does not hold a percentage against an amount of money', async () => {
    const r = await rule('Discounts of 30% do not require approval.', 'Discounts of $20 or more must be approved by the sales director.'); // prettier-ignore
    expect(r.verdict).not.toBe('STOP');
    expect(r.verdict).not.toBe('CLEAR');
  });
});

describe('days and months', () => {
  it('holds a term against its limit', async () => {
    const limit = 'Payment terms of more than 60 days must be approved by the finance controller.';
    expect((await rule('Payment terms of 90 days do not require approval.', limit)).verdict).toBe('STOP');
    expect((await rule('Payment terms of 60 days do not require approval.', limit)).verdict).toBe(
      'UNCHECKED',
    );
  });
});

describe('rupees', () => {
  it('reads lakh and crore', () => {
    expect(parseAmount('₹5 lakh')).toBe(500_000);
    expect(parseAmount('2.5 crore')).toBe(25_000_000);
    expect(parseAmount('₹6,00,000')).toBe(600_000);
  });

  it('compares rupees with rupees, however they are written', async () => {
    for (const n of ['₹6 lakh', '₹6,00,000', '₹600,000'])
      expect((await rule(`Export deals of ${n} do not require approval.`, EXPORT)).verdict, n).toBe('STOP');
    expect((await rule('Export deals of ₹4 lakh do not require approval.', EXPORT)).verdict).toBe(
      'UNCHECKED',
    );
  });

  it('never compares rupees with dollars', async () => {
    const r = await rule('Export deals of $600,000 do not require approval.', EXPORT);
    expect(r.verdict).toBe('REVIEW');
  });
});
