/**
 * The deal desk: one deal, or one plan in words, held against the rules in
 * force. The verdict always comes from a single check of the whole wording, so
 * it replays from the plan and the rules it names. No model is asked.
 * Browser-safe: the page, the Catalyst function and the recorded run share it.
 */
import { buildPlanEvidence, type PlanCheckResult, type PlanVerdict } from '../core/planCheck';
import { wayThrough, type WayThrough } from '../core/wayThrough';
import type { EvidenceRecord } from '../core/types';
import { STRICTNESS, tryPlan } from '../meko/caseFile';
import { TENANT, evidenceOf, inForce, safeDecision, type DecisionOnRecord } from '../meko/record';
import { allowed, approvedBy, dealSchema, termsOf, unapproved, type Deal } from './deal';
import { breaks, holdsSometimes, mayTouch, readRule, readTerms, restated } from './reader';

export interface DeskRuling {
  verdict: PlanVerdict;
  /** What the caller does with it. The desk never approves a deal; it only says there is nothing against it. */
  action: 'block' | 'ask' | 'allow';
  receipt: string;
  /** The deal in words, as ruled on. */
  plan: string;
  /** One paragraph for a person: the rule that was broken, word for word. */
  message: string;
  result: PlanCheckResult;
  way: WayThrough | null;
  /** Rules in force that may touch this deal and that the desk could not apply. They make it a person's call. */
  unapplied: string[];
  /** The rules in force it was held against, in the words the engine was given. */
  rules: DecisionOnRecord[];
  asOf: string;
}

const ACTION: Record<PlanVerdict, DeskRuling['action']> = {
  STOP: 'block',
  REVIEW: 'ask',
  UNCHECKED: 'allow',
  CLEAR: 'allow',
};

const plain = async (text: string, asker: string, at: string) =>
  (await buildPlanEvidence(TENANT, asker, text, at)).evidence;

/**
 * The deal in words. A term can be said three ways: it goes ahead, nobody
 * approved it, or a role did. Each is tried against the rules, and the one that
 * says what the rules ask about is kept: a ban first, then an approval on the
 * record that a rule asks for, then the missing approval.
 */
const notesOf = (d: Deal) => {
  const notes = d.notes.replace(/\s+/g, ' ').trim();
  return notes && !/[.!?]$/.test(notes) ? `${notes}.` : notes;
};

async function wordsFor(deal: Deal, rules: EvidenceRecord[], asker: string, now: Date): Promise<string> {
  const at = now.toISOString();
  const verdictOf = async (text: string) =>
    (await tryPlan({ plan: await plain(text, asker, at), record: rules, now })).result.verdict;
  const sentences: string[] = [];
  for (const { subject } of termsOf(deal)) {
    if ((await verdictOf(allowed(subject))) === 'STOP') {
      sentences.push(allowed(subject));
      continue;
    }
    let said = unapproved(subject);
    let best = await verdictOf(said);
    for (const role of deal.approvals) {
      const text = approvedBy(subject, role);
      const v = await verdictOf(text);
      // An approval no rule speaks to is not an answer to the rule that was broken.
      if (v === 'CLEAR' || (v !== 'UNCHECKED' && STRICTNESS[v] < STRICTNESS[best])) [said, best] = [text, v];
      if (best === 'CLEAR') break;
    }
    sentences.push(said);
  }
  if (deal.notes.trim()) sentences.push(notesOf(deal));
  return sentences.join(' ');
}

function messageFor(r: PlanCheckResult, way: WayThrough | null, wrote: ReadonlyMap<string, string>): string {
  const against = r.conflicts
    .filter((c) => c.level === r.verdict)
    .map(
      (c) =>
        `“${c.planQuote}” Rule ${c.decisionEvidenceId} says “${wrote.get(c.decisionEvidenceId) ?? c.decisionQuote}”`,
    )
    .join(' ');
  const follows = [...new Set(r.followed.map((f) => f.decisionEvidenceId))].join(', ');
  switch (r.verdict) {
    case 'STOP': {
      const revised = way?.swaps.flatMap((s) => (s.revised ? [s.revised] : [])).join(' ');
      return `Stopped. ${against} ${revised ? `This would pass: “${revised}”` : `Change the deal to fit${/\bapprov/i.test(against) && /must be/i.test(against) ? ', or get the approval the rule asks for' : ''}.`}`;
    }
    case 'REVIEW':
      return `A person decides. ${against || r.summary}`;
    case 'CLEAR':
      return `Nothing on record is against this. It follows ${follows}.`;
    case 'UNCHECKED': {
      const open = [...new Set([...r.unchecked, ...r.unread])].map((q) => `“${q}”`).join(' ');
      return `No rule on record stops this.${follows ? ` It follows ${follows}.` : ''} No rule covers: ${open || 'anything in it.'} That is not an approval.`;
    }
  }
}

/** Rule on a deal, or on a plan in words. */
export async function ruleAtDesk(
  ask: { deal: Deal } | { plan: string },
  record: readonly DecisionOnRecord[],
  now: Date,
  asker = 'crm',
): Promise<DeskRuling> {
  const at = now.toISOString();
  const written = record.map(safeDecision).filter((d) => inForce(d, at));
  const rules = written.filter((d) => !holdsSometimes(d.text)).map(restated);
  // Quoted in the company's own words, not in the engine's.
  const wrote = new Map(written.map((d) => [d.id, d.text]));
  const evidence = await Promise.all(rules.map(evidenceOf));
  const terms = 'plan' in ask ? readTerms(ask.plan) : null;
  const deal = 'deal' in ask ? ask.deal : terms ? dealSchema.parse(terms) : null;
  const words = deal ? await wordsFor(deal, evidence, asker, now) : (ask as { plan: string }).plan;
  const plan = await plain(words, asker, at);
  const { result, receipt } = await tryPlan({ plan, record: evidence, now });
  const way = wayThrough({ tenantId: TENANT, plan, record: evidence, now });

  const spoken = new Set([...result.conflicts, ...result.followed].map((c) => c.decisionEvidenceId));
  const touched = new Set(deal ? termsOf(deal).map((t) => t.term) : mayTouch(`${plan.extractedText} no`));
  const open = written.filter((d) => {
    const r = readRule(d.text);
    if (r) return !!deal && !spoken.has(d.id) && breaks(deal, r);
    return !spoken.has(d.id) && mayTouch(d.text).some((t) => touched.has(t));
  });
  // Notes say what else was promised. One that no rule settles has been read by nobody.
  const notes = deal?.notes.trim() ? (await plain(notesOf(deal), asker, at)).extractedText : '';
  const unsettled = [...new Set([...result.unchecked, ...result.unread])].filter((q) => notes.includes(q));
  const person = ACTION[result.verdict] === 'allow' && (open.length > 0 || unsettled.length > 0);
  const why = [
    ...open.map((d) => `The desk cannot apply rule ${d.id} by itself: “${d.text}”`),
    ...unsettled.map((q) => `No rule settles this note: “${q}”`),
  ].join(' ');
  return {
    verdict: result.verdict,
    action: person ? 'ask' : ACTION[result.verdict],
    receipt,
    plan: plan.extractedText,
    message: person ? `A person decides. ${why}` : messageFor(result, way, wrote),
    unapplied: open.map((d) => d.id),
    result,
    way,
    rules,
    asOf: at,
  };
}
