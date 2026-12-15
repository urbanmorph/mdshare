/** The presence chip: who else has the document open, or null when it's only you. The list
 *  includes you, by name, so your own name is left out (others with the same name merge with
 *  you; presence is approximate). */
export function presenceText(viewers: { name: string }[], myName: string): string | null {
  const others = viewers.filter((v) => v.name !== myName);
  if (others.length === 0) return null;
  const rest = others.length - 1;
  if (rest === 0) return `${others[0].name} is here`;
  return `${others[0].name} and ${rest} ${rest === 1 ? "other" : "others"} are here`;
}
