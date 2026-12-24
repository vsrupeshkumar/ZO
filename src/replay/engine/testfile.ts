/** One test file with nothing to install: `node --test dispatch.test.mjs`. */
import type { ReplayCase } from './case';

/**
 * The checks are written out again here, in a few lines, and use nothing of the
 * engine. If the two ever disagree, one of them is wrong.
 */
export function testFile(c: ReplayCase): string {
  // JSON is valid JavaScript, and no text from the case is ever put anywhere but inside it.
  return `// Made by ContextCourt Replay. Run it with: node --test <this file>
//
// It tests the key below. To see it fail, put the old key back:
//   REPLAY_KEY=${c.wrong.key.join(',')} node --test <this file>
// To test your own automation, point it at a module whose default export takes the messages
// in order and returns the records it makes, as [{ field: value }]:
//   AUTOMATION=./my-automation.mjs node --test <this file>
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import test from 'node:test';

const CASE = ${JSON.stringify(c, null, 2)};

const { mapping, deliveries, expected } = CASE;
const KEY = process.env.REPLAY_KEY === undefined ? CASE.right.key : process.env.REPLAY_KEY.split(',').filter(Boolean);
const normal = (v) => String(v ?? '').normalize('NFC').trim() || null;
const day = (at) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: mapping.timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(
    Date.parse(at),
  );
const value = (d, name) => {
  const field = mapping.fields.find((f) => f.name === name);
  if (!field) throw new Error('No such field: ' + name);
  return field.from === 'received day' ? day(d.receivedAt) : normal(d.fields[name]);
};
const written = [...new Set([...mapping.scope, ...mapping.identity, ...mapping.payload])];

function firstWins(messages) {
  const seen = new Set();
  const records = [];
  for (const d of messages) {
    const key = [...mapping.scope, ...KEY].map((f) => [f, value(d, f)]);
    // Without a key, every message counts.
    if (KEY.length && (key.some(([, v]) => v === null) || seen.has(JSON.stringify(key)))) continue;
    seen.add(JSON.stringify(key));
    records.push(Object.fromEntries(written.map((f) => [f, value(d, f)])));
  }
  return records;
}

const automation = process.env.AUTOMATION
  ? (await import(pathToFileURL(resolve(process.env.AUTOMATION)).href)).default
  : firstWins;
const plain = (record) => JSON.stringify(written.map((f) => [f, normal(record[f])]));

test('every request leads to exactly one record, and to the right one', async () => {
  const records = await automation(structuredClone(deliveries));
  assert.deepEqual(
    records.map(plain).sort(),
    expected.map((e) => plain({ ...e.fields, ...e.payload })).sort(),
  );
});
`;
}
