/** Milliseconds for a D1 timestamp. SQLite's datetime('now') carries no zone, but it is UTC. */
export function parseSqliteDate(value: string): number {
  return Date.parse(/[zZ]$|[+-]\d\d:?\d\d$/.test(value) ? value : value.replace(" ", "T") + "Z");
}

/** "just now", "5m ago", "3h ago" or "2d ago": the age of a D1 timestamp at the time `now`. */
export function timeAgo(value: string, now: number): string {
  return ageText(now - parseSqliteDate(value));
}

/** "just now", "5m ago", "3h ago" or "2d ago" for an age in milliseconds. */
export function ageText(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}
