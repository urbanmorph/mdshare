/** The presence chip: who else has the document open, or null when it's only you. `others`
 *  comes from the server (lib/presence.ts othersPresent): your own session is already left out,
 *  and `count` counts sessions, so two anonymous readers see each other. */
export function presenceText(others: { names: string[]; count: number }): string | null {
  if (others.count === 0 || others.names.length === 0) return null;
  const rest = others.count - 1;
  if (rest === 0) return `${others.names[0]} is here`;
  return `${others.names[0]} and ${rest} ${rest === 1 ? "other" : "others"} are here`;
}
