// Made by ContextCourt Replay. Run it with: node --test <this file>
//
// It tests the key below. To see it fail, put the old key back:
//   REPLAY_KEY=order,day node --test <this file>
// To test your own automation, point it at a module whose default export takes the messages
// in order and returns the records it makes, as [{ field: value }]:
//   AUTOMATION=./my-automation.mjs node --test <this file>
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import test from 'node:test';

const CASE = {
  "format": "contextcourt-replay-case/1",
  "title": "The count was right, the parcels were not",
  "about": "Four messages came in around midnight. The warehouse expected three dispatches.",
  "mapping": {
    "noun": "dispatch",
    "nouns": "dispatches",
    "timeZone": "Asia/Kolkata",
    "scope": [
      "account"
    ],
    "identity": [
      "order",
      "parcel"
    ],
    "payload": [
      "service"
    ],
    "fields": [
      {
        "name": "order",
        "label": "Order",
        "use": "candidate"
      },
      {
        "name": "parcel",
        "label": "Parcel",
        "use": "candidate"
      },
      {
        "name": "day",
        "label": "Day received",
        "use": "candidate",
        "from": "received day"
      },
      {
        "name": "service",
        "label": "Service level",
        "use": "candidate"
      },
      {
        "name": "account",
        "label": "Account",
        "use": "excluded",
        "why": "Always in the key: order numbers are only unique inside one account."
      }
    ]
  },
  "deliveries": [
    {
      "id": "M-01",
      "receivedAt": "2027-01-12T23:59:58+05:30",
      "fields": {
        "account": "AC-7",
        "order": "O-41",
        "parcel": "01",
        "service": "STANDARD"
      }
    },
    {
      "id": "M-02",
      "receivedAt": "2027-01-13T00:00:03+05:30",
      "after": "M-01",
      "fields": {
        "account": "AC-7",
        "order": "O-41",
        "parcel": "01",
        "service": "STANDARD"
      }
    },
    {
      "id": "M-03",
      "receivedAt": "2027-01-13T00:00:08+05:30",
      "fields": {
        "account": "AC-7",
        "order": "O-41",
        "parcel": "02",
        "service": "STANDARD"
      }
    },
    {
      "id": "M-04",
      "receivedAt": "2027-01-13T00:00:12+05:30",
      "fields": {
        "account": "AC-7",
        "order": "O-42",
        "parcel": "01",
        "service": "STANDARD"
      }
    }
  ],
  "requests": {
    "M-01": "P",
    "M-02": "P",
    "M-03": "Q",
    "M-04": "R"
  },
  "expected": [
    {
      "request": "P",
      "fields": {
        "account": "AC-7",
        "order": "O-41",
        "parcel": "01"
      },
      "payload": {
        "service": "STANDARD"
      }
    },
    {
      "request": "Q",
      "fields": {
        "account": "AC-7",
        "order": "O-41",
        "parcel": "02"
      },
      "payload": {
        "service": "STANDARD"
      }
    },
    {
      "request": "R",
      "fields": {
        "account": "AC-7",
        "order": "O-42",
        "parcel": "01"
      },
      "payload": {
        "service": "STANDARD"
      }
    }
  ],
  "wrong": {
    "key": [
      "order",
      "day"
    ],
    "revision": "first-wins/1:day+order",
    "found": "3 expected. 3 created. 1 repeated. 1 missing."
  },
  "right": {
    "key": [
      "order",
      "parcel"
    ],
    "revision": "first-wins/1:order+parcel"
  },
  "assumes": [
    "Nothing had been handled before the first message.",
    "Messages are handled one at a time, in the order listed.",
    "Days are counted in Asia/Kolkata.",
    "The first message for a request is kept. Later ones never write over it."
  ]
};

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
