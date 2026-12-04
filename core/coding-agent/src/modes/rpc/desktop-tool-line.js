// The desktop worker and renderer use the same wording for tool targets.
const TOOL_KINDS = [
  ['command', /^(?:bash|bg_run|bg_wait|shell|terminal|process)$/],
  ['read', /^read(?:_|$)/],
  ['edit', /^(?:edit|multi_?edit|write|apply_patch|patch)$/],
  ['agent', /^subagent/],
  ['plan', /^(?:goal|todo|checkpoint)$/],
  ['memory', /memory|recall|remember/],
  ['web', /web|fetch|browser|ui_explore|visual_review|github/],
  ['search', /grep|glob|find|search|^ls$|navigation/],
];
export const toolKind = name => TOOL_KINDS.find(([, pattern]) => pattern.test(String(name ?? '')))?.[0] ?? 'other';
const firstLine = value => String(value ?? '').split('\n').map(line => line.trim()).find(Boolean) ?? '';
export const squeeze = (value, limit = 140) => { const text = String(value ?? '').replace(/\s+/g, ' ').trim(); return text.length > limit ? `${text.slice(0, limit - 1)}…` : text; };
/** Names whose default capitalization is not enough. Legacy `yuncontext` rows are
 * still in saved transcripts, so both spellings render with the current brand. */
const TOOL_TITLES = {
  yuncontext: 'YusContext',
  yuncontext_record: 'YusContext record',
  yuscontext: 'YusContext',
  yuscontext_record: 'YusContext record',
};
const pretty = name => { const exact = TOOL_TITLES[String(name ?? '')]; if (exact) return exact; const words = String(name || 'tool').replace(/[_-]+/g, ' ').trim(); return words.charAt(0).toUpperCase() + words.slice(1); };
export const listArg = value => {
  if (Array.isArray(value)) return value;
  if (typeof value !== 'string' || !value.trimStart().startsWith('[')) return [];
  try { const parsed = JSON.parse(value); return Array.isArray(parsed) ? parsed : []; } catch { return []; }
};
const toolPath = args => args.path || args.file || args.file_path || args.filePath || '';
export const toolFiles = tool => {
  const args = tool?.args && typeof tool.args === 'object' ? tool.args : {};
  const many = listArg(args.files).map(file => typeof file === 'string' ? file : file?.path).filter(Boolean);
  return many.length ? many : toolPath(args) ? [String(toolPath(args))] : [];
};

const RUNNING = { Ran: 'Running', Read: 'Reading', Edited: 'Editing', Wrote: 'Writing', Searched: 'Searching', Listed: 'Listing', Started: 'Starting' };
export function toolLine(tool) {
  const line = describeTool(tool);
  return tool?.status === 'running' && RUNNING[line.verb] ? { ...line, verb: RUNNING[line.verb] } : line;
}
function describeTool(tool) {
  const args = tool?.args && typeof tool.args === 'object' ? tool.args : {}, name = String(tool?.name || 'tool'), kind = toolKind(name);
  const text = value => squeeze(firstLine(value)), path = toolPath(args);
  if (name === 'bash') return { kind, verb: 'Ran', detail: text(args.command), code: true };
  if (name === 'bg_run') return { kind, verb: 'Started', detail: text(args.command || args.name), code: true };
  if (kind === 'read') return { kind, verb: 'Read', detail: squeeze(toolFiles(tool).join(', ')) || text(args.symbol || args.name), code: true };
  if (kind === 'edit') return { kind, verb: name === 'write' ? 'Wrote' : 'Edited', detail: text(path), code: true };
  if (name === 'ls') return { kind, verb: 'Listed', detail: text(path || '.'), code: true };
  if (kind === 'search') return { kind, verb: 'Searched', detail: squeeze([text(args.pattern || args.query || args.name), path ? `in ${text(path)}` : ''].filter(Boolean).join(' ')), code: true };
  if (kind === 'agent') {
    const tasks = listArg(args.tasks), chain = listArg(args.chain), agents = list => list.map(step => step?.agent).filter(Boolean);
    if (tasks.length) return { kind, verb: `${tasks.length} agents at once`, detail: squeeze(agents(tasks).join(', ')) };
    if (chain.length) return { kind, verb: `${chain.length} agents in turn`, detail: squeeze(agents(chain).join(' → ')) };
    if (args.agent && args.task) return { kind, verb: pretty(args.agent), detail: text(args.task) };
    return { kind, verb: 'Subagents', detail: squeeze([args.action, args.agent].filter(Boolean).join(' · ')) };
  }
  const target = path || args.url || args.query || args.pattern || args.command || args.name || args.task || args.prompt || args.message || args.taskId || '';
  return { kind, verb: pretty(name), detail: squeeze([args.action, target && target !== args.action ? text(target) : ''].filter(Boolean).join(' · ')), code: kind === 'command' };
}

export function shortPath(path, limit = 44) {
  const text = String(path ?? '');
  if (text.length <= limit) return text;
  const parts = text.split(/[\\/]/).filter(Boolean);
  const separator = text.includes('\\') ? '\\' : '/';
  const tail = parts.length > 2 ? `…${separator}${parts.slice(-2).join(separator)}` : text;
  return tail.length <= limit ? tail : `…${tail.slice(-(limit - 1))}`;
}
