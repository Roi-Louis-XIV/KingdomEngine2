/** Découpe un long texte en morceaux (aux sauts de ligne) pour les messages Discord. */
export function splitMessage(text: string, max = 1900): string[] {
  const out: string[] = [];
  let cur = '';
  for (const line of text.split('\n')) {
    const l = line.length > max ? line.slice(0, max - 1) + '…' : line;
    if (cur && cur.length + 1 + l.length > max) {
      out.push(cur);
      cur = l;
    } else cur = cur ? `${cur}\n${l}` : l;
  }
  if (cur.trim()) out.push(cur);
  return out;
}
