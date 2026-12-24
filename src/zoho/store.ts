/**
 * Where the desk keeps its rules and its rulings: two tables in the Catalyst
 * Data Store. Rows are read through the table API and never by building a ZCQL
 * string, so nothing a person types can become part of a query.
 */
import { z } from 'zod';
import type { PlanVerdict } from '../core/planCheck';
import type { DecisionOnRecord } from '../meko/record';
import type { Deal } from './deal';

export interface StoredRuling {
  receipt: string;
  recordId: string;
  asker: string;
  verdict: PlanVerdict;
  message: string;
  plan: string;
  /** The deal as asked, so a changed rule can be tried on it again. Null when a plan in words was asked. */
  deal: Deal | null;
  asOf: string;
}

export interface DeskStore {
  rules(): Promise<DecisionOnRecord[]>;
  save(r: StoredRuling): Promise<void>;
  /** Newest first. */
  rulings(limit: number): Promise<StoredRuling[]>;
}

export class MemoryStore implements DeskStore {
  private kept: StoredRuling[] = [];
  constructor(private readonly record: DecisionOnRecord[]) {}
  rules = async () => this.record;
  save = async (r: StoredRuling) => void this.kept.unshift(r);
  rulings = async (limit: number) => this.kept.slice(0, limit);
}

/** The part of `zcatalyst-sdk-node` 3.x the desk uses. */
export interface CatalystApp {
  datastore(): { table(name: string): CatalystTable };
}
interface CatalystTable {
  insertRow(row: Record<string, unknown>): Promise<unknown>;
  getPagedRows(page: { nextToken?: string; maxRows?: number }): Promise<{
    data: Array<Record<string, unknown>>;
    more_records?: boolean;
    next_token?: string;
  }>;
}

export const RULES_TABLE = 'DeskRules';
export const RULINGS_TABLE = 'DeskRulings';

const date = z.preprocess(
  (v) => (v === null || v === '' ? undefined : v),
  z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}/)
    .transform((s) => s.slice(0, 10))
    .optional(),
);
const ruleRow = z.object({
  Rule_ID: z.string().regex(/^[\w.:-]{1,64}$/),
  Rule_Text: z.string().min(1),
  In_Force_From: date,
  In_Force_Until: date,
  Source_Note: z.string().nullish(),
});

/** One row of the rules table, or of the sample CSV, as a decision. */
export function ruleFromRow(row: unknown): DecisionOnRecord {
  const r = ruleRow.safeParse(row);
  if (!r.success) {
    const id = (row as { Rule_ID?: unknown } | null)?.Rule_ID;
    throw new Error(`Rule ${typeof id === 'string' ? id : '(no id)'}: ${r.error.issues[0]!.message}`);
  }
  const { Rule_ID, Rule_Text, In_Force_From, In_Force_Until, Source_Note } = r.data;
  return {
    id: Rule_ID,
    text: Rule_Text,
    source: 'manual',
    ...(In_Force_From ? { from: In_Force_From } : {}),
    ...(In_Force_Until ? { until: In_Force_Until } : {}),
    ...(Source_Note ? { cite: Source_Note } : {}),
  };
}

export class CatalystStore implements DeskStore {
  constructor(private readonly app: CatalystApp) {}

  private async all(name: string): Promise<Array<Record<string, unknown>>> {
    const table = this.app.datastore().table(name);
    const rows: Array<Record<string, unknown>> = [];
    let nextToken: string | undefined;
    do {
      const page = await table.getPagedRows({ maxRows: 200, ...(nextToken ? { nextToken } : {}) });
      rows.push(...page.data);
      nextToken = page.more_records ? page.next_token : undefined;
    } while (nextToken);
    return rows;
  }

  /** A rule that cannot be read fails the check. Leaving it out would let through what it forbids. */
  rules = async () => (await this.all(RULES_TABLE)).map(ruleFromRow);

  save = async (r: StoredRuling) => {
    await this.app
      .datastore()
      .table(RULINGS_TABLE)
      .insertRow({
        Receipt: r.receipt,
        Record_ID: r.recordId,
        Asker: r.asker,
        Verdict: r.verdict,
        Message: r.message,
        Plan_Text: r.plan,
        Deal_JSON: r.deal ? JSON.stringify(r.deal) : '',
        Ruled_At: r.asOf,
      });
  };

  rulings = async (limit: number) =>
    (await this.all(RULINGS_TABLE))
      .map((row) => ({
        receipt: String(row.Receipt),
        recordId: String(row.Record_ID ?? ''),
        asker: String(row.Asker),
        verdict: row.Verdict as PlanVerdict,
        message: String(row.Message),
        plan: String(row.Plan_Text),
        deal: row.Deal_JSON ? (JSON.parse(String(row.Deal_JSON)) as Deal) : null,
        asOf: String(row.Ruled_At),
      }))
      .sort((a, b) => (a.asOf < b.asOf ? 1 : a.asOf > b.asOf ? -1 : 0))
      .slice(0, limit);
}
