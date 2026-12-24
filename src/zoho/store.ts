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
  action: DeskAction;
  /** The exact terms, for an approval to be tied to. Empty for a plan in words. */
  seal: string;
  /** The deal by name, as a digest. */
  dealKey: string;
  /** Who saved the deal, as a digest, so they cannot approve it themselves. Empty when not told. */
  owner: string;
  asOf: string;
}

export type DeskAction = 'block' | 'ask' | 'allow';

/** One role's approval of the exact terms behind a seal. */
export interface Approval {
  seal: string;
  /** The deal by name, to say that an approval was for other terms. */
  dealKey: string;
  role: string;
  by: string;
  terms: string;
  asOf: string;
}

/** Who may approve as what. */
export interface Approver {
  email: string;
  role: string;
}

/** What the website bot told a customer it may have. */
export interface Promised {
  id: string;
  deal: Deal;
  receipt: string;
  asOf: string;
  until: string;
}

export interface DeskStore {
  rules(): Promise<DecisionOnRecord[]>;
  save(r: StoredRuling): Promise<void>;
  /** Newest first. */
  rulings(limit: number): Promise<StoredRuling[]>;
  approvers(): Promise<Approver[]>;
  approvals(): Promise<Approval[]>;
  approve(a: Approval): Promise<void>;
  promises(): Promise<Promised[]>;
  promise(p: Promised): Promise<void>;
  /** Make the record read like this: new rules are added, ended ones get their last day. None is deleted. */
  rewrite(next: readonly DecisionOnRecord[]): Promise<void>;
}

export class MemoryStore implements DeskStore {
  private kept: StoredRuling[] = [];
  private approved: Approval[] = [];
  private promised: Promised[] = [];
  constructor(
    private record: DecisionOnRecord[],
    private readonly people: Approver[] = [],
  ) {}
  rules = async () => this.record;
  save = async (r: StoredRuling) => void this.kept.unshift(r);
  rulings = async (limit: number) => this.kept.slice(0, limit);
  approvers = async () => this.people;
  approvals = async () => this.approved;
  approve = async (a: Approval) => void this.approved.push(a);
  promises = async () => this.promised;
  promise = async (p: Promised) => void this.promised.push(p);
  rewrite = async (next: readonly DecisionOnRecord[]) => void (this.record = [...next]);
}

/** The part of `zcatalyst-sdk-node` 3.x the desk uses. */
export interface CatalystApp {
  datastore(): { table(name: string): CatalystTable };
}
interface CatalystTable {
  insertRow(row: Record<string, unknown>): Promise<unknown>;
  updateRow(row: Record<string, unknown>): Promise<unknown>;
  getPagedRows(page: { nextToken?: string; maxRows?: number }): Promise<{
    data: Array<Record<string, unknown>>;
    more_records?: boolean;
    next_token?: string;
  }>;
}

export const RULES_TABLE = 'DeskRules';
export const RULINGS_TABLE = 'DeskRulings';
export const APPROVERS_TABLE = 'DeskApprovers';
export const APPROVALS_TABLE = 'DeskApprovals';
export const PROMISES_TABLE = 'DeskPromises';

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
        Action: r.action,
        Seal: r.seal,
        Deal_Key: r.dealKey,
        Owner_Key: r.owner,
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
        action: row.Action as DeskAction,
        seal: String(row.Seal ?? ''),
        dealKey: String(row.Deal_Key ?? ''),
        owner: String(row.Owner_Key ?? ''),
        asOf: String(row.Ruled_At),
      }))
      .sort((a, b) => (a.asOf < b.asOf ? 1 : a.asOf > b.asOf ? -1 : 0))
      .slice(0, limit);

  private insert = async (table: string, row: Record<string, unknown>) =>
    void (await this.app.datastore().table(table).insertRow(row));

  approvers = async () =>
    (await this.all(APPROVERS_TABLE)).map((r) => ({
      email: String(r.Email ?? ''),
      role: String(r.Role ?? ''),
    }));

  approvals = async () =>
    (await this.all(APPROVALS_TABLE)).map((r) => ({
      seal: String(r.Seal),
      dealKey: String(r.Deal_Key ?? ''),
      role: String(r.Role),
      by: String(r.Approved_By),
      terms: String(r.Terms ?? ''),
      asOf: String(r.Approved_At),
    }));

  approve = (a: Approval) =>
    this.insert(APPROVALS_TABLE, {
      Seal: a.seal,
      Deal_Key: a.dealKey,
      Role: a.role,
      Approved_By: a.by,
      Terms: a.terms,
      Approved_At: a.asOf,
    });

  promises = async () =>
    (await this.all(PROMISES_TABLE)).map((r) => ({
      id: String(r.Promise_ID),
      deal: JSON.parse(String(r.Deal_JSON)) as Deal,
      receipt: String(r.Receipt),
      asOf: String(r.Promised_At),
      until: String(r.Valid_Until),
    }));

  promise = (p: Promised) =>
    this.insert(PROMISES_TABLE, {
      Promise_ID: p.id,
      Deal_JSON: JSON.stringify(p.deal),
      Receipt: p.receipt,
      Promised_At: p.asOf,
      Valid_Until: p.until,
    });

  rewrite = async (next: readonly DecisionOnRecord[]) => {
    const rows = new Map((await this.all(RULES_TABLE)).map((r) => [String(r.Rule_ID), r]));
    // New rules first: if the second half fails, both are in force, and nothing got looser.
    for (const d of next)
      if (!rows.has(d.id))
        await this.insert(RULES_TABLE, {
          Rule_ID: d.id,
          Rule_Text: d.text,
          In_Force_From: d.from ?? null,
          In_Force_Until: d.until ?? null,
          Source_Note: d.cite ?? '',
        });
    for (const d of next) {
      const row = rows.get(d.id);
      if (row && d.until && ruleFromRow(row).until !== d.until)
        await this.app
          .datastore()
          .table(RULES_TABLE)
          .updateRow({ ROWID: row.ROWID, In_Force_Until: d.until });
    }
  };
}
