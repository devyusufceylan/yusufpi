// The closing status of a turn: the one bold line a finished answer ends with, telling the user
// whether the session may be closed. The conversation draws it as a coloured banner.
const SESSION = String.raw`(this|the|your)\s+session`;
const PATTERNS = [
  ['wait', new RegExp(String.raw`^(please\s+wait\b|(please\s+)?(don['’]?t|do\s+not)\s+close\s+${SESSION}\b)`, 'i')],
  ['done', new RegExp(String.raw`^(all\s+done\b|(done[,.:]\s*)?you\s+can\s+close\s+${SESSION}\b)`, 'i')],
  ['turn', /^your\s+turn\s*:/i],
];

/** 'done' | 'wait' | 'turn' for a closing status line, otherwise null. */
export function closingStatus(text) {
  const line = String(text ?? '').trim();
  if (!line || line.length > 400 || line.includes('\n')) return null;
  for (const [kind, pattern] of PATTERNS) if (pattern.test(line)) return kind;
  return null;
}
