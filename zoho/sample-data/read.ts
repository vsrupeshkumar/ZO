/** The sample rules and deals, read from the same CSV files that are imported into Zoho. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { DecisionOnRecord } from '../../src/meko/record';
import { ruleFromRow } from '../../src/zoho/store';

/** Rows of a CSV file with a header line. Quoted cells may hold commas; no cell holds a line break. */
function parse(csv: string, file: string): Array<Record<string, string>> {
  const lines = csv.trim().split(/\r?\n/);
  const cells = (line: string) =>
    [...line.matchAll(/(?:^|,)(?:"((?:[^"]|"")*)"|([^,"]*))/g)].map(
      (m) => m[1]?.replace(/""/g, '"') ?? m[2]!,
    );
  const [head, ...body] = lines.map(cells);
  return body.map((r) => {
    if (r.length !== head!.length)
      throw new Error(`${file}: "${r[0]}" has ${r.length} cells, not ${head!.length}.`);
    return Object.fromEntries(head!.map((name, i) => [name, r[i]!]));
  });
}

const rows = (file: string) => parse(readFileSync(resolve(import.meta.dirname, file), 'utf8'), file);

/** Rules from the text of a CSV file with the columns of the DeskRules table. */
export const rulesIn = (csv: string): DecisionOnRecord[] => parse(csv, 'rules').map(ruleFromRow);

export const sampleRules = (): DecisionOnRecord[] => rows('rules.csv').map(ruleFromRow);

export interface SampleDeal {
  id: string;
  asker: 'crm' | 'cliq' | 'zia-agent';
  /** As CRM sends it: every value is text, and an empty field is "". */
  deal: Record<string, string>;
  /** What we think should happen to it. Read by the run and the tests, never by the desk. */
  expected: 'block' | 'ask' | 'allow';
}

export const sampleDeals = (): SampleDeal[] =>
  rows('deals.csv').map((r) => ({
    id: r.Deal_Name!,
    asker: r.Asker as SampleDeal['asker'],
    deal: {
      amount: r.Amount!,
      currency: r.Currency!,
      discountPercent: r.Discount_Percent!,
      refundAmount: r.Refund_Amount!,
      paymentTermsDays: r.Payment_Terms_Days!,
      contractMonths: r.Contract_Months!,
      approvals: r.Approvals!,
      notes: r.Notes!,
    },
    expected: r.Expected_Action as SampleDeal['expected'],
  }));
