/** Words in a markdown document: runs of text that hold a letter or digit, so markdown
 *  symbols (#, -, |, ---, **) don't count. Works for any script. */
export function countWords(markdown: string): number {
  let n = 0;
  for (const token of markdown.split(/\s+/)) if (/[\p{L}\p{N}]/u.test(token)) n++;
  return n;
}
