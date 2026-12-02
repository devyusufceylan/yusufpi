// Where everything sits on the map, in the map's own units (1040 × 780).
export const WORLD = [0, 0, 1040, 780];
export const PIE_ONLY = [232, 100, 576, 580];
export const CENTRE = { x: 520, y: 390 };
export const FILLING = { inner: 64, outer: 200, rat: 104 };
export const CRUST = { inner: 204, outer: 231, crimp: 257, names: 267, rim: 249, base: 215 };

export const round = n => Math.round(n * 10) / 10;
export function polar(radius, degrees) {
  const a = degrees * Math.PI / 180;
  return [round(CENTRE.x + radius * Math.cos(a)), round(CENTRE.y + radius * Math.sin(a))];
}
const at = (radius, degrees) => polar(radius, degrees).join(' ');

// The loop reads clockwise from the lower left, where the ask arrives.
export const SLICES = [
  ['ask', 135, 'Your input'], ['context', 180, 'Context'], ['model', 225, 'Model call'], ['reply', 270, 'Reply'],
  ['tool-call', 315, 'Tool call'], ['gates', 0, 'Gates'], ['tool-run', 45, 'Tool runs'], ['result', 90, 'Result'],
];

// Crust order puts each subsystem beside the part of the loop it mostly touches.
export const RING = [
  ['goals', 'Goals'], ['memory', 'Memory'], ['models', 'Models'], ['runtime', 'Runtime'], ['media', 'Media'],
  ['safety', 'Safety'], ['web', 'Web'], ['quality', 'Checks'], ['session', 'Sessions'],
];
export const RING_GAP = 2.4;
export const RING_CENTRED_ON_FIRST = 135;

export const BOXES = {
  skills: { x: 96, y: 74, w: 160, h: 50, kind: 'disk', label: 'Skills' },
  you: { x: 96, y: 190, w: 160, h: 50, kind: 'you', label: 'You' },
  window: { x: 96, y: 312, w: 160, h: 50, kind: 'process', label: 'Window' },
  main: { x: 96, y: 436, w: 160, h: 50, kind: 'process', label: 'Main process' },
  worker: { x: 96, y: 564, w: 160, h: 50, kind: 'process', label: 'Session worker' },
  terminal: { x: 96, y: 668, w: 160, h: 50, kind: 'process', label: 'Command line' },
  providers: { x: 520, y: 46, w: 232, h: 50, kind: 'model', label: 'Model providers' },
  files: { x: 944, y: 226, w: 160, h: 48, kind: 'tool', label: 'Files' },
  shell: { x: 944, y: 314, w: 160, h: 48, kind: 'tool', label: 'Shell, sandbox' },
  browser: { x: 944, y: 402, w: 160, h: 48, kind: 'tool', label: 'Browser' },
  web: { x: 944, y: 490, w: 160, h: 48, kind: 'tool', label: 'Web' },
  media: { x: 944, y: 578, w: 160, h: 48, kind: 'tool', label: 'Media' },
  sessions: { x: 336, y: 744, w: 160, h: 48, kind: 'disk', label: 'Sessions' },
  memory: { x: 520, y: 744, w: 160, h: 48, kind: 'disk', label: 'Memory' },
  'project-notes': { x: 704, y: 744, w: 160, h: 48, kind: 'disk', label: 'Project notes' },
};
export const SUBAGENTS = { x: 930, y: 708, tarts: [['helper', 864], ['legwork', 930], ['advisor', 996]] };

const toTool = (angle, y) => {
  const [x0, y0] = polar(CRUST.rim, angle);
  return `M${x0} ${y0}C${x0 + 36} ${y0} 826 ${y} 864 ${y}`;
};

// Each line is drawn in the direction the data moves, so the dashes travel the right way.
export const EDGES = [
  { from: 'you', to: 'terminal', kind: 'ask', d: 'M16 190Q4 190 4 204V654Q4 668 16 668' },
  { from: 'terminal', to: 'ask', kind: 'ask', d: `M176 668C240 668 246 570 ${at(CRUST.rim, 150)}` },
  { from: 'skills', to: 'context', kind: 'disk', d: `M176 74C250 80 226 300 ${at(CRUST.rim, 193)}` },
  { from: 'you', to: 'window', kind: 'ask', d: 'M96 216V286', label: ['your text', 108, 256] },
  { from: 'window', to: 'main', kind: 'process', d: 'M96 338V410', label: ['Electron IPC', 108, 379] },
  { from: 'main', to: 'worker', kind: 'process', d: 'M96 462V538', label: ['JSON lines', 108, 505] },
  { from: 'worker', to: 'ask', kind: 'ask', d: `M176 556C244 556 252 520 ${at(CRUST.rim, 150)}` },
  { from: 'model', to: 'providers', kind: 'model', d: `M${at(CRUST.rim, 247)}C412 104 420 88 442 72` },
  { from: 'providers', to: 'reply', kind: 'model', d: `M598 72C620 88 628 104 ${at(CRUST.rim, 293)}` },
  { from: 'tool-run', to: 'files', kind: 'tool', d: toTool(334, 226) },
  { from: 'tool-run', to: 'shell', kind: 'tool', d: toTool(349, 314) },
  { from: 'tool-run', to: 'browser', kind: 'tool', d: toTool(12, 402) },
  { from: 'tool-run', to: 'web', kind: 'tool', d: toTool(24, 490) },
  { from: 'tool-run', to: 'media', kind: 'tool', d: toTool(45, 578) },
  { from: 'result', to: 'sessions', kind: 'disk', d: `M${at(CRUST.rim, 113)}C390 684 346 692 336 720` },
  { from: 'memory', to: 'context', kind: 'disk', d: `M520 720C520 692 548 668 ${at(CRUST.rim, 82)}` },
  { from: 'project-notes', to: 'context', kind: 'disk', d: `M704 720C694 690 668 668 ${at(CRUST.rim, 56)}` },
  { from: 'worker', to: 'subagents', kind: 'agents', d: `M${at(CRUST.rim, 51)}C720 650 784 690 832 692` },
];

export const LENS_REACHES = {
  goals: [], safety: ['shell', 'files'], quality: [], memory: ['memory', 'project-notes', 'sessions'],
  models: ['providers', 'subagents'], web: ['browser', 'web'], media: ['media'], runtime: ['providers'], session: ['sessions'],
};

export function sector(r0, r1, a0, a1) {
  const large = a1 - a0 > 180 ? 1 : 0;
  return `M${at(r0, a0)}L${at(r1, a0)}A${r1} ${r1} 0 ${large} 1 ${at(r1, a1)}L${at(r0, a1)}A${r0} ${r0} 0 ${large} 0 ${at(r0, a0)}Z`;
}

export function scallop(a0, a1) {
  const mid = (a0 + a1) / 2;
  // Neighbours touch, so the bumps read as one crimped edge.
  return `M${at(CRUST.inner, a0)}L${at(CRUST.outer, a0)}Q${at(CRUST.crimp, mid)} ${at(CRUST.outer, a1)}L${at(CRUST.inner, a1)}A${CRUST.inner} ${CRUST.inner} 0 0 0 ${at(CRUST.inner, a0)}Z`;
}

// A name that curves with the crust and stays upright on the lower half.
export function nameArc(mid, half = 34) {
  const below = Math.sin(mid * Math.PI / 180) > .05;
  const radius = below ? CRUST.names + 11 : CRUST.names;
  const [from, to] = below ? [mid + half, mid - half] : [mid - half, mid + half];
  return `M${at(radius, from)}A${radius} ${radius} 0 0 ${below ? 0 : 1} ${at(radius, to)}`;
}

export function arcPath(radius, a0, a1) {
  const sweep = (a1 - a0 + 360) % 360;
  return `M${at(radius, a0)}A${radius} ${radius} 0 ${sweep > 180 ? 1 : 0} 1 ${at(radius, a1)}`;
}
