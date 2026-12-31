/** The moments covered by Bangladesh days, both included; undefined when neither end is set. */
export function dhakaRange(from?: string, to?: string): { gte?: Date; lt?: Date } | undefined {
  if (!from && !to) return undefined;
  const start = (d: string) => Date.parse(`${d}T00:00:00+06:00`);
  return { ...(from ? { gte: new Date(start(from)) } : {}), ...(to ? { lt: new Date(start(to) + 86_400_000) } : {}) };
}
