/** Says in words why a record is missing or was made twice. Every word comes from the run. No model writes it. */
import type { Row, Trial } from './judge';
import { labelOf, nameOf, valueOf, type Delivery, type Incident, type Mapping } from './model';

const values = (d: Delivery, key: readonly string[], m: Mapping) =>
  key.map((f) => `${labelOf(m, f)} ${valueOf(d, f, m) ?? '(blank)'}`).join(', ');
const list = (l: readonly string[]) =>
  l.length < 2 ? (l[0] ?? '') : `${l.slice(0, -1).join(', ')} and ${l.at(-1)}`;

export function explain(row: Row, { ran }: Trial, i: Incident, key: readonly string[]): string[] {
  const m = i.mapping;
  const by = new Map(i.deliveries.map((d) => [d.id, d]));
  const mine = i.deliveries.filter((d) => (i.requests[d.id] ?? null) === row.request);
  const out: string[] = [];
  const makers = row.made.flatMap((e) => (e.from && by.has(e.from) ? [by.get(e.from)!] : []));

  const open = makers.filter((d) => (i.requests[d.id] ?? null) === null).map((d) => d.id);
  if (open.length) {
    out.push(
      `${list(makers.map((d) => d.id))} made a ${m.noun} for ${row.name}.`,
      `Nobody has said whether ${list(open)} repeats a request or is a new one. Only the owner can decide that.`,
    );
  } else if (row.made.length > 1) {
    out.push(`${list(makers.map((d) => d.id))} asked for the same ${m.noun}, ${row.name}.`);
    const differ = key.filter((f) => new Set(makers.map((d) => valueOf(d, f, m))).size > 1);
    out.push(
      differ.length
        ? `Their keys were not the same: ${differ
            .map(
              (f) =>
                `${labelOf(m, f)} was ${list([...new Set(makers.map((d) => valueOf(d, f, m) ?? '(blank)'))])}`,
            )
            .join('; ')}. So each of them made one.`
        : `Nothing in the automation recognised the second one, so each of them made one.`,
    );
  }
  for (const d of mine) {
    const held = ran.held.find((h) => h.delivery === d.id);
    if (held)
      out.push(
        `${d.id} has no ${labelOf(m, held.field).toLowerCase()}. It made nothing, and waits for a person.`,
      );
    const skip = ran.skipped.find((s) => s.delivery === d.id);
    const kept = skip && by.get(skip.keptFrom);
    if (!kept) continue;
    if (row.made.length === 0) {
      out.push(
        `${d.id} asked for ${row.name}. ${kept.id} had asked for ${nameOf(kept.fields, m)} before it.`,
      );
      out.push(
        `Both had the same key${key.length ? `: ${values(d, key, m)}` : ''}. So the automation took ${d.id} for a repeat and left it out.`,
      );
    } else out.push(`${d.id} is a repeat of ${kept.id}. It was left out, as it should be.`);
  }
  if (row.changed.length)
    out.push(`${list(row.changed.map((f) => labelOf(m, f)))} on the record is not what the message said.`);
  if (!out.length)
    out.push(
      row.made.length
        ? `${makers[0]?.id ?? 'A message'} made it, once.`
        : `No record has the name ${row.name}, and the run does not say why.`,
    );
  return out;
}
