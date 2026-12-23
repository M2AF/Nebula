// Count repeated tool calls only after the same name and arguments failed.
export function repetitionStats(events) {
  const failed = new Set(), causes = {};
  const ordered = value => Array.isArray(value) ? value.map(ordered) : value && typeof value === 'object'
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, ordered(value[key])])) : value;
  let repeats = 0;
  for (const event of events) {
    const name = event.name ?? event.tool;
    const args = event.args ?? {};
    const key = name + JSON.stringify(ordered(args));
    if (failed.has(key)) {
      repeats++;
      const cause = /old_text was not found/.test(event.error ?? event.result?.error ?? '') ? 'old-text-missing' : 'other';
      causes[cause] = (causes[cause] ?? 0) + 1;
    }
    if (event.ok === false || event.result?.ok === false) failed.add(key);
  }
  return { calls: events.length, repeats, share: events.length ? repeats / events.length : 0, causes };
}
