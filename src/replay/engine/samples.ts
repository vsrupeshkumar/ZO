/** Made-up incidents to start from. No real company, person or shipment is in them. */
import { dice } from './explore';
import type { Delivery, Incident, Mapping } from './model';

export const dispatches: Mapping = {
  noun: 'dispatch',
  nouns: 'dispatches',
  timeZone: 'Asia/Kolkata',
  scope: ['account'],
  identity: ['order', 'parcel'],
  payload: ['service'],
  fields: [
    { name: 'order', label: 'Order', use: 'candidate' },
    { name: 'parcel', label: 'Parcel', use: 'candidate' },
    { name: 'day', label: 'Day received', use: 'candidate', from: 'received day' },
    { name: 'service', label: 'Service level', use: 'candidate' },
    {
      name: 'account',
      label: 'Account',
      use: 'excluded',
      why: 'Always in the key: order numbers are only unique inside one account.',
    },
  ],
};
export const visits: Mapping = {
  noun: 'visit',
  nouns: 'visits',
  timeZone: 'Asia/Kolkata',
  scope: ['account'],
  identity: ['case', 'visit'],
  payload: ['skill'],
  fields: [
    { name: 'case', label: 'Service case', use: 'candidate' },
    { name: 'visit', label: 'Visit', use: 'candidate' },
    { name: 'day', label: 'Day received', use: 'candidate', from: 'received day' },
    { name: 'skill', label: 'Skill needed', use: 'candidate' },
    {
      name: 'account',
      label: 'Account',
      use: 'excluded',
      why: 'Always in the key: case numbers are only unique inside one account.',
    },
  ],
};

/** id, time, order, parcel, the owner's request, and what it repeats. */
type Line = [string, string, string | null, string | null, string | null, string?];
const make = (
  title: string,
  about: string,
  lines: Line[],
  more: Partial<Record<string, Record<string, string>>> = {},
): Incident => ({
  title,
  about,
  mapping: dispatches,
  deliveries: lines.map(([id, at, order, parcel, , after]): Delivery => ({
    id,
    receivedAt: `${at}+05:30`,
    ...(after ? { after } : {}),
    fields: { account: 'AC-7', order, parcel, service: 'STANDARD', ...more[id] },
  })),
  requests: Object.fromEntries(lines.map(([id, , , , r]) => [id, r])),
});

const warehouse = make(
  'The count was right, the parcels were not',
  'Four messages came in around midnight. The warehouse expected three dispatches.',
  [
    ['M-01', '2027-01-12T23:59:58', 'O-41', '01', 'P'],
    ['M-02', '2027-01-13T00:00:03', 'O-41', '01', 'P', 'M-01'],
    ['M-03', '2027-01-13T00:00:08', 'O-41', '02', 'Q'],
    ['M-04', '2027-01-13T00:00:12', 'O-42', '01', 'R'],
  ],
);

const serviceVisits: Incident = {
  title: 'The same mistake in service visits',
  about: 'A service case can need several visits. The engine is the same. Only the field names differ.',
  mapping: visits,
  deliveries: (
    [
      ['S-01', '2027-01-20T23:58:40', 'C-7', 'V-1'],
      ['S-02', '2027-01-21T00:01:10', 'C-7', 'V-1', 'S-01'],
      ['S-03', '2027-01-21T00:04:00', 'C-7', 'V-2'],
      ['S-04', '2027-01-21T00:06:30', 'C-9', 'V-1'],
    ] as const
  ).map(([id, at, c, visit, after]) => ({
    id,
    receivedAt: `${at}+05:30`,
    ...(after ? { after } : {}),
    fields: { account: 'AC-7', case: c, visit, skill: 'ELECTRICAL' },
  })),
  requests: { 'S-01': 'A', 'S-02': 'A', 'S-03': 'B', 'S-04': 'C' },
};

/** Many orders around two midnights, a third of the messages sent twice. The same every time. */
function busyNight(): Incident {
  const roll = dice(41);
  const lines: Line[] = [];
  let at = Date.parse('2027-01-12T18:00:00Z');
  const stamp = () =>
    new Date((at += 60_000 * (1 + Math.floor(roll() * 90))) + 19_800_000).toISOString().slice(0, 19);
  let n = 0;
  const id = () => `B-${String(++n).padStart(2, '0')}`;
  for (let k = 0; k < 24; k++) {
    const order = `O-${50 + Math.floor(k / 3)}`;
    const parcel = `0${(k % 3) + 1}`;
    const first = id();
    lines.push([first, stamp(), order, parcel, `${order}-${parcel}`]);
    if (roll() < 0.35) lines.push([id(), stamp(), order, parcel, `${order}-${parcel}`, first]);
  }
  return make(
    'A busy night',
    `${lines.length} messages over two days. Too many to read, so the engine has to find the few that matter.`,
    lines,
  );
}

export const SAMPLES: Record<string, Incident> = {
  warehouse,
  control: make('Nothing wrong', 'Three messages for three parcels, on one day.', [
    ['M-01', '2027-01-13T09:00:00', 'O-41', '01', 'P'],
    ['M-02', '2027-01-14T09:00:05', 'O-42', '01', 'Q'],
    ['M-03', '2027-01-15T09:00:09', 'O-43', '01', 'R'],
  ]),
  retry: make('One message sent twice', 'The same message twice within a minute.', [
    ['M-01', '2027-01-13T09:00:00', 'O-41', '01', 'P'],
    ['M-02', '2027-01-13T09:00:40', 'O-41', '01', 'P', 'M-01'],
  ]),
  second: make('A real second parcel', 'Two parcels of one order, a few seconds apart.', [
    ['M-01', '2027-01-13T09:00:00', 'O-41', '01', 'P'],
    ['M-02', '2027-01-13T09:00:04', 'O-41', '02', 'Q'],
  ]),
  midnight: make(
    'Sent twice across midnight',
    'One message, and its repeat five seconds later on the next day.',
    [
      ['M-01', '2027-01-12T23:59:58', 'O-41', '01', 'P'],
      ['M-02', '2027-01-13T00:00:03', 'O-41', '01', 'P', 'M-01'],
    ],
  ),
  late: make(
    'Handled out of order',
    'The repeat and the second parcel are handled before the first message.',
    [
      ['M-02', '2027-01-13T00:00:03', 'O-41', '01', 'P'],
      ['M-03', '2027-01-13T00:00:08', 'O-41', '02', 'Q'],
      ['M-01', '2027-01-12T23:59:58', 'O-41', '01', 'P'],
    ],
  ),
  replacement: make(
    'A replacement, or a repeat?',
    'Parcel 01 is asked for again a day later. Nobody has said whether it was lost and must be sent again.',
    [
      ['M-01', '2027-01-13T09:00:00', 'O-41', '01', 'P'],
      ['M-02', '2027-01-14T10:30:00', 'O-41', '01', null],
    ],
  ),
  contradiction: make(
    'Answers that cannot both be true',
    'The owner calls two messages separate dispatches, but both name order O-41, parcel 01.',
    [
      ['M-01', '2027-01-13T09:00:00', 'O-41', '01', 'P'],
      ['M-02', '2027-01-13T09:00:20', 'O-41', '01', 'Q'],
    ],
  ),
  blank: make('A message without a parcel number', 'It cannot be matched, so it must wait for a person.', [
    ['M-01', '2027-01-13T09:00:00', 'O-41', '01', 'P'],
    ['M-02', '2027-01-13T09:00:20', 'O-41', null, 'Q'],
  ]),
  accounts: make(
    'Two accounts, the same order number',
    'O-41 means something else in each account.',
    [
      ['M-01', '2027-01-13T09:00:00', 'O-41', '01', 'P'],
      ['M-02', '2027-01-13T09:00:20', 'O-41', '01', 'Q'],
    ],
    { 'M-02': { account: 'AC-9' } },
  ),
  visits: serviceVisits,
  busy: busyNight(),
};
