/** The page to paste a Deluge function into, at GET /lab. It holds no rules and no records, so it needs no key itself. */
import { createHash } from 'node:crypto';
import sample from '../../../zoho/lab/won_deal.dg?raw';
import records from '../../../zoho/lab/won_deal.json?raw';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const SCRIPT = `
const $ = (id) => document.getElementById(id);
let fixed = '';
$('form').addEventListener('submit', async (e) => {
  e.preventDefault();
  let scenario;
  try {
    scenario = $('scenario').value.trim() ? JSON.parse($('scenario').value) : undefined;
  } catch {
    $('says').textContent = 'The records are not valid JSON.';
    return;
  }
  $('go').disabled = true;
  $('copy').hidden = true;
  $('says').textContent = 'Breaking it at every call…';
  try {
    const res = await fetch('rehearse', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-desk-key': $('key').value },
      body: JSON.stringify({ script: $('script').value, scenario, page: true }),
    });
    const got = await res.json();
    $('says').textContent = got.message || got.error;
    $('report').hidden = !got.page;
    $('report').srcdoc = got.page || '';
    fixed = got.fix ? got.fix.script : '';
    $('copy').hidden = !fixed;
  } catch {
    $('says').textContent = 'The lab did not answer. Nothing was tested.';
  }
  $('go').disabled = false;
});
$('copy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(fixed);
    $('says').textContent = 'The safer script is copied. Do what the report lists under "Before you use it" first.';
  } catch {
    $('says').textContent = 'The browser did not allow copying. The script is at the end of the report.';
  }
});
`;

const CSS = `
:root{color-scheme:light dark;--ink:#1a1d24;--soft:#5a6272;--line:#c3c9d4;--page:#fff;--code:#f5f6f8;--act:#1b57c4;--on-act:#fff}
@media(prefers-color-scheme:dark){:root{--ink:#e9ecf2;--soft:#a5aebd;--line:#454d5c;--page:#13161c;--code:#1c2028;--act:#8db4ff;--on-act:#0b1830}}
*{box-sizing:border-box}
body{margin:0;background:var(--page);color:var(--ink);font:16px/1.55 system-ui,"Segoe UI",Helvetica,Arial,sans-serif}
main{max-width:64rem;margin:0 auto;padding:2.5rem 1.25rem 1rem}
h1{font-size:2rem;line-height:1.2;margin:0 0 .5rem;text-wrap:balance}
p{margin:.4rem 0;max-width:44rem}
label{display:block;font-weight:600;margin:1.25rem 0 .35rem}
textarea,input{width:100%;color:inherit;background:var(--code);border:1px solid var(--line);border-radius:6px;padding:.75rem;font:13px/1.5 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;tab-size:2}
#script{height:22rem}#scenario{height:14rem}input{max-width:24rem}
summary{cursor:pointer;font-weight:600;margin-top:1.25rem}
.row{display:flex;flex-wrap:wrap;gap:.75rem;align-items:center;margin:1.5rem 0 .5rem}
button{font:inherit;font-weight:600;min-height:2.75rem;padding:.5rem 1.1rem;border-radius:6px;border:1px solid var(--act);background:var(--act);color:var(--on-act);cursor:pointer}
button.second{background:none;color:var(--act)}button:disabled{opacity:.55;cursor:default}
:focus-visible{outline:3px solid var(--act);outline-offset:2px}
#says{min-height:1.6rem;font-weight:600}
iframe{display:block;width:100%;height:85vh;border:0;border-top:1px solid var(--line)}
[hidden]{display:none}`;

export const LAB_CSP = `default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${createHash('sha256').update(SCRIPT).digest('base64')}'; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'`;

export const LAB_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Crash-test a Deluge function</title><style>${CSS}</style></head><body><main>
<h1>Crash-test a Deluge function</h1>
<p>The lab runs it in a model of Zoho, breaks it at every call, runs it again and runs it twice at once. Then it shows which failures bill somebody twice or leave work half done. It touches no real record.</p>
<form id="form">
<label for="script">Deluge function</label>
<textarea id="script" spellcheck="false" required>${esc(sample)}</textarea>
<details><summary>Records it starts from</summary>
<p id="about">Empty this and the lab guesses them from the script.</p>
<textarea id="scenario" spellcheck="false" aria-label="Records it starts from, as JSON" aria-describedby="about">${esc(records)}</textarea></details>
<label for="key">Desk key</label>
<input id="key" type="password" autocomplete="off" required>
<div class="row"><button id="go">Break it</button><button id="copy" type="button" class="second" hidden>Copy the safer script</button></div>
</form>
<p id="says" role="status"></p>
</main><iframe id="report" title="What the lab found" sandbox hidden></iframe>
<script>${SCRIPT}</script></body></html>
`;
