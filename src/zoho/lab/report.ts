/** What the lab found, as one page to send to somebody: no script, nothing loaded from anywhere. */
import { findingWords, verdictWords, type LabResult } from './lab';
import { serious, type Fault, type Finding, type Rehearsal, type Try } from './rehearse';

/** The first line of every report, so that one is only ever written over another. */
export const LAB_MARK = '<!doctype html><!-- ContextCourt crash test -->';
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const CSS = `
:root{color-scheme:light dark;--ink:#1a1d24;--soft:#5a6272;--line:#d9dde5;--page:#fff;--bad:#b3261e;--on-bad:#fff;--fine:#dcebe2;--on-fine:#175233;--code:#f5f6f8}
@media(prefers-color-scheme:dark){:root{--ink:#e9ecf2;--soft:#a5aebd;--line:#363d4a;--page:#13161c;--bad:#ff8f85;--on-bad:#2b0704;--fine:#1d3a2a;--on-fine:#a4dfbd;--code:#1c2028}}
*{box-sizing:border-box}
body{margin:0;background:var(--page);color:var(--ink);font:16px/1.55 system-ui,"Segoe UI",Helvetica,Arial,sans-serif}
main{max-width:64rem;margin:0 auto;padding:2.5rem 1.25rem 4rem}
h1{font-size:2rem;line-height:1.2;margin:0 0 .5rem;text-wrap:balance}
h2{font-size:1.3rem;margin:2.75rem 0 .75rem}
h3{font-size:1.05rem;margin:0 0 .35rem}
p{margin:.4rem 0;max-width:44rem}.soft{color:var(--soft)}
.two{display:grid;gap:2rem;grid-template-columns:repeat(auto-fit,minmax(min(100%,24rem),1fr))}
.wide{overflow-x:auto}
table{border-collapse:separate;border-spacing:3px;font-size:.85rem}
th{font-weight:600;text-align:left;padding:.15rem .4rem .15rem 0;vertical-align:bottom}
td{height:1.75rem;min-width:1.75rem;padding:0 .3rem;text-align:center;border-radius:3px;background:var(--fine);color:var(--on-fine)}
td.bad{background:var(--bad);color:var(--on-bad);font-weight:700}
td.none{background:none;color:var(--soft)}
article{border-top:1px solid var(--line);padding:1rem 0}
ol{margin:.4rem 0;padding-left:1.5rem}li{margin:.15rem 0;overflow-wrap:anywhere}
pre{background:var(--code);padding:1rem;overflow-x:auto;font:13px/1.5 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;tab-size:2;border-radius:6px}
pre b{font-weight:inherit;background:var(--fine);color:var(--on-fine);display:inline-block;min-width:100%}`;

const HOW: [Fault, string][] = [
  ['refused', 'Zoho says no'],
  ['lost', 'Never arrives'],
  ['unheard', 'Done, answer lost'],
  ['stopped', 'Stopped right after'],
];
const cell = (tries: Try[]) =>
  !tries.length
    ? '<td class="none">–</td>'
    : tries.some((t) => t.bad)
      ? '<td class="bad">✕</td>'
      : '<td>✓</td>';

/** Every failure tried, one square each. */
function map(r: Rehearsal, title: string): string {
  const calls = Array.from({ length: r.calls }, (_, i) => i);
  const plain = r.tries.filter((t) => t.plan.again && !t.plan.fault && !t.plan.lagging);
  const lag = r.tries.filter((t) => t.plan.lagging);
  const rows = calls
    .map((at) => {
      const c = r.outside[at]!;
      return `<tr><th scope="row">${esc(`${c.line}. ${c.what}`)}</th>${HOW.map(([how]) =>
        cell(r.tries.filter((t) => t.plan.fault?.at === at && t.plan.fault.how === how)),
      ).join('')}</tr>`;
    })
    .join('');
  const overlap = [...calls, r.calls]
    .map(
      (a) =>
        `<tr><th scope="row">${a}</th>${calls
          .map((b) => cell(r.tries.filter((t) => t.plan.overlap?.a === a && t.plan.overlap.b === b + 1)))
          .join('')}</tr>`,
    )
    .join('');
  return `<section><h3>${esc(title)}</h3>
<p><strong>${esc(verdictWords(r))}</strong></p>
<div class="wide"><table><thead><tr><th scope="col">Line and call</th>${HOW.map(([, w]) => `<th scope="col">${w}</th>`).join('')}</tr></thead><tbody>${rows}
<tr><th scope="row">The same event, twice</th>${cell(plain)}</tr>
${lag.length ? `<tr><th scope="row">Again, before search catches up</th>${cell(lag)}</tr>` : ''}</tbody></table></div>
<p class="soft">Two runs at once. Down: calls run A makes before run B gets in. Across: calls B makes before A goes on.</p>
<div class="wide"><table><thead><tr><th scope="col">A \\ B</th>${calls.map((b) => `<th scope="col">${b + 1}</th>`).join('')}</tr></thead><tbody>${overlap}</tbody></table></div>
${r.skipped ? `<p>${r.skipped} failures were not tried: out of time.</p>` : ''}</section>`;
}

const finding = (f: Finding, tried: number) => `<article><h3>Line ${f.line}. ${esc(findingWords(f))}</h3>
<p class="soft">In ${f.cases} of ${tried} failures. The plainest one:</p>
<ol>${f.story.map((s) => `<li>${esc(s)}</li>`).join('')}</ol></article>`;

/** The new script, with the lines that are new marked. */
function marked(before: string, after: string): string {
  const old = before.split('\n');
  let at = 0;
  return after
    .split('\n')
    .map((l) => {
      const i = old.indexOf(l, at);
      if (i >= 0 && (l.trim().length > 1 || i === at)) {
        at = i + 1;
        return esc(l);
      }
      return `<b>${esc(l) || ' '}</b>`;
    })
    .join('\n');
}

export function labHtml(name: string, script: string, r: LabResult): string {
  const { rehearsal: h, repair: fix } = r;
  const problems = h.findings.filter(serious);
  const notes = h.findings.filter((f) => !serious(f));
  const title = `${name}: ${verdictWords(h)}`;
  return `${LAB_MARK}
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>${esc(title)}</title><style>${CSS}</style></head><body><main>
<h1>${esc(title)}</h1>
<p>${r.guessed ? 'No scenario was given, so the records were guessed from the script.' : esc(h.about)}</p>
${h.caught.length ? `<p>With nothing broken, the script still caught an error (${esc(h.caught[0]!)}). The scenario may not fit it.</p>` : ''}
<h2>Every failure tried</h2>
<div class="two">${map(h, 'As it is')}${fix ? map(fix.after, 'With the fix') : ''}</div>
${problems.length ? `<h2>What goes wrong</h2>${problems.map((f) => finding(f, h.tried)).join('')}` : ''}
${notes.length ? `<h2>Good to know</h2>${notes.map((f) => finding(f, h.tried)).join('')}` : ''}
${
  fix
    ? `<h2>The fix</h2><ol>${fix.changes.map((c) => `<li>${esc(c)}</li>`).join('')}</ol>
${fix.setup.length ? `<p><strong>Before you use it:</strong> ${esc(fix.setup.join(' '))}</p>` : ''}
${
  fix.after.findings.some(serious)
    ? `<h3>Still open</h3><ol>${fix.after.findings
        .filter(serious)
        .map((f) => `<li>Line ${f.line}. ${esc(findingWords(f))}</li>`)
        .join('')}</ol>`
    : ''
}
<pre>${marked(script, fix.script)}</pre>`
    : problems.length
      ? '<h2>The fix</h2><p>The lab has none it can stand behind for this script.</p>'
      : ''
}
<h2>What this does not show</h2>
<p class="soft">The script ran in a model of Zoho built from its public documentation, not in Zoho. Only this one scenario was tried. A branch it does not reach was not tested.</p>
</main></body></html>
`;
}
