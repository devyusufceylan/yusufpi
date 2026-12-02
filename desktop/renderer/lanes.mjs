export function laneFor(name) {
  const key = String(name ?? '').trim().toLowerCase();
  if (key.includes('helper')) return 1;
  if (/legwork|worker/.test(key)) return 2;
  if (/advisor|consult/.test(key)) return 3;
  if (/scout|explor|research/.test(key)) return 4;
  if (/review|judge/.test(key)) return 5;
  let hash = 0;
  for (const char of key) hash = (Math.imul(hash, 31) + char.codePointAt(0)) >>> 0;
  return (hash % 6) + 1;
}

export function laneInitials(name) {
  const words = String(name ?? '').match(/\p{L}[\p{L}\p{M}]*/gu) ?? [];
  const initials = words.slice(0, 2).map((word) => [...word][0]).join('').toUpperCase();
  return [...initials].slice(0, 2).join('') || 'A';
}
