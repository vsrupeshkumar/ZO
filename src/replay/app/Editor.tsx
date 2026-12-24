import { nameOf, type Delivery, type Incident } from '../engine/model';

const parts = (at: string) => /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?)(?:\.\d+)?(.*)$/.exec(at)!;

/** Everything the board shows can be changed here. Results follow at once. */
export function Editor({ incident: i, onChange }: { incident: Incident; onChange: (i: Incident) => void }) {
  const m = i.mapping;
  const own = m.fields.filter((f) => !f.from).map((f) => f.name);
  const put = (d: Delivery, change: Partial<Delivery>) =>
    onChange({ ...i, deliveries: i.deliveries.map((x) => (x === d ? { ...d, ...change } : x)) });
  const names = [...new Set(Object.values(i.requests).filter((r): r is string => r !== null))];
  const fresh = (used: string[], make: (n: number) => string) => {
    let n = 1;
    while (used.includes(make(n))) n++;
    return make(n);
  };
  const add = () => {
    const last = i.deliveries.at(-1)!;
    const part = m.identity.at(-1)!;
    const id = fresh(
      i.deliveries.map((d) => d.id),
      (n) => `N-${String(n).padStart(2, '0')}`,
    );
    const [, , offset = ''] = parts(last.receivedAt);
    const minutes = /([+-])(\d{2}):(\d{2})/.exec(offset);
    const shift = minutes
      ? (minutes[1] === '-' ? -1 : 1) * (Number(minutes[2]) * 60 + Number(minutes[3]))
      : 0;
    const next =
      new Date(Date.parse(last.receivedAt) + 5_000 + shift * 60_000).toISOString().slice(0, 19) + offset;
    const same = i.deliveries.filter((d) =>
      m.identity.slice(0, -1).every((f) => d.fields[f] === last.fields[f]),
    );
    const value = fresh(
      same.map((d) => d.fields[part] ?? ''),
      (n) => (part === 'visit' ? `V-${n}` : String(n).padStart(2, '0')),
    );
    const request = fresh(names, (n) => `New ${n}`);
    onChange({
      ...i,
      deliveries: [...i.deliveries, { id, receivedAt: next, fields: { ...last.fields, [part]: value } }],
      requests: { ...i.requests, [id]: request },
    });
  };
  return (
    <details className="editor">
      <summary>Change the messages</summary>
      <div className="scroll">
        <table>
          <thead>
            <tr>
              <th scope="col">Message</th>
              <th scope="col">Received</th>
              {own.map((f) => (
                <th key={f} scope="col">
                  {m.fields.find((x) => x.name === f)!.label}
                </th>
              ))}
              <th scope="col">Asks for</th>
              <th scope="col">
                <span className="unseen">Remove</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {i.deliveries.map((d) => {
              const [, local = '', offset = ''] = parts(d.receivedAt);
              return (
                <tr key={d.id}>
                  <th scope="row">{d.id}</th>
                  <td>
                    <input
                      type="datetime-local"
                      step={1}
                      aria-label={`${d.id} received`}
                      value={local}
                      onChange={(e) => e.target.value && put(d, { receivedAt: e.target.value + offset })}
                    />
                  </td>
                  {own.map((f) => (
                    <td key={f}>
                      <input
                        size={9}
                        maxLength={60}
                        aria-label={`${d.id} ${m.fields.find((x) => x.name === f)!.label}`}
                        value={d.fields[f] ?? ''}
                        onChange={(e) => put(d, { fields: { ...d.fields, [f]: e.target.value || null } })}
                      />
                    </td>
                  ))}
                  <td>
                    <select
                      aria-label={`What ${d.id} asks for`}
                      value={i.requests[d.id] ?? ''}
                      onChange={(e) => {
                        const v = e.target.value;
                        const request = v === '+' ? fresh(names, (n) => `New ${n}`) : v || null;
                        onChange({ ...i, requests: { ...i.requests, [d.id]: request } });
                      }}
                    >
                      <option value="">Nobody has said</option>
                      {names.map((r) => (
                        <option key={r} value={r}>
                          Request {r}:{' '}
                          {nameOf(i.deliveries.find((x) => i.requests[x.id] === r)?.fields ?? {}, m)}
                        </option>
                      ))}
                      <option value="+">A request of its own</option>
                    </select>
                  </td>
                  <td>
                    <button
                      type="button"
                      className="quiet"
                      disabled={i.deliveries.length < 2}
                      aria-label={`Remove ${d.id}`}
                      onClick={() => onChange({ ...i, deliveries: i.deliveries.filter((x) => x !== d) })}
                    >
                      Remove
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <button type="button" onClick={add}>
        Add a message for a new {m.fields.find((f) => f.name === m.identity.at(-1))!.label.toLowerCase()}
      </button>
    </details>
  );
}
