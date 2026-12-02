// The map: the agent loop is the filling of a pie, every extension is one scallop of its crust.
import { svg, ease, reducedMotion } from './dom.mjs';
import {
  WORLD, PIE_ONLY, CENTRE, FILLING, CRUST, SLICES, RING, RING_GAP, RING_CENTRED_ON_FIRST, BOXES, SUBAGENTS, EDGES,
  LENS_REACHES, polar, sector, scallop, nameArc, arcPath,
} from './pie-geometry.mjs';

const LAP_DEGREES_PER_MS = 360 / 16000;

export function createPie(data, { onPick, onHover }) {
  const parts = new Map();          // key -> element, e.g. "stage:gates", "ext:advisor"
  const scallopAngle = new Map();
  const root = svg('svg', { class: 'arch-map', viewBox: WORLD.join(' '), preserveAspectRatio: 'xMidYMid meet', role: 'group', 'aria-label': 'Map of how a request moves through YunusPi' });

  const register = (key, node) => { parts.set(key, node); node.classList.add('dimmable'); return node; };
  const pressable = (node, kind, id, name) => {
    node.setAttribute('role', 'button');
    node.setAttribute('tabindex', kind === 'ext' ? '-1' : '0');
    node.setAttribute('aria-label', name);
    node.dataset[kind] = id;
    node.addEventListener('click', event => { event.stopPropagation(); onPick({ kind, id }); });
    node.addEventListener('keydown', event => {
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); event.stopPropagation(); onPick({ kind, id }); }
    });
    return node;
  };

  const lines = svg('g', { class: 'arch-lines' });
  for (const edge of EDGES) {
    const group = svg('g', { class: `arch-edge kind-${edge.kind}` },
      svg('path', { class: 'arch-track', d: edge.d }),
      svg('path', { class: 'arch-flow', d: edge.d }),
      edge.label && svg('text', { class: 'arch-edge-name', x: edge.label[1], y: edge.label[2], text: edge.label[0] }));
    lines.append(register(`edge:${edge.from}>${edge.to}`, group));
  }

  const filling = svg('g', { class: 'arch-filling' });
  for (const [id, angle, label] of SLICES) {
    const radius = 146 + 12 * Math.abs(Math.cos(angle * Math.PI / 180));
    const [x, y] = polar(radius, angle);
    const group = svg('g', { class: `arch-slice slice-${id}` },
      svg('path', { d: sector(FILLING.inner, FILLING.outer, angle - 22.5, angle + 22.5) }),
      svg('text', { x, y: y + 6, text: label }));
    filling.append(register(`stage:${id}`, pressable(group, 'stage', id, `Loop stage: ${data.stageIndex[id].label}`)));
  }

  const hub = svg('g', { class: 'arch-hub', 'aria-hidden': 'true' },
    svg('circle', { cx: CENTRE.x, cy: CENTRE.y, r: FILLING.inner - 5 }),
    svg('text', { class: 'arch-hub-title', x: CENTRE.x, y: CENTRE.y - 2, text: 'the loop' }),
    svg('text', { class: 'arch-hub-sub', x: CENTRE.x, y: CENTRE.y + 21, text: data.loopOwner.label }));

  // The turn arrow: clockwise round the filling, which is also the way the rat runs.
  const [tipX, tipY] = polar(80, 205);
  const turn = svg('g', { class: 'arch-turn', 'aria-hidden': 'true' },
    svg('path', { d: arcPath(80, 245, 205) }),
    svg('path', { class: 'arch-turn-tip', d: 'M-7 5L0 -7L7 5Z', transform: `translate(${tipX} ${tipY}) rotate(25)` }));

  const crust = svg('g', { class: 'arch-crust' }, svg('circle', { class: 'arch-crust-base', cx: CENTRE.x, cy: CENTRE.y, r: CRUST.base }));
  const names = svg('g', { class: 'arch-names' });
  const lead = svg('path', { class: 'arch-lead', d: '' });
  const total = data.extensions.length;
  const step = (360 - RING.length * RING_GAP) / total;
  const firstCount = data.extensions.filter(item => item.subsystem === RING[0][0]).length;
  let angle = RING_CENTRED_ON_FIRST - firstCount * step / 2;
  const ringOrder = [];
  for (const [subsystem, shortName] of RING) {
    const members = data.extensions.filter(item => item.subsystem === subsystem);
    const start = angle;
    for (const item of members) {
      const group = svg('g', { class: item.line.startsWith('Off by default') ? 'arch-scallop is-off' : 'arch-scallop' },
        svg('path', { d: scallop(angle, angle + step) }));
      scallopAngle.set(item.id, angle + step / 2);
      crust.append(register(`ext:${item.id}`, pressable(group, 'ext', item.id, `Extension: ${item.name}`)));
      group.addEventListener('pointerenter', event => onHover(item, event));
      group.addEventListener('pointerleave', () => onHover(null));
      ringOrder.push(item.id);
      angle += step;
    }
    const id = `arch-name-${subsystem}`;
    const name = svg('g', { class: 'arch-name' },
      svg('path', { id, d: nameArc((start + angle) / 2), fill: 'none' }),
      svg('text', {}, svg('textPath', { href: `#${id}`, startOffset: '50%', text: shortName })));
    names.append(register(`group:${subsystem}`, pressable(name, 'group', subsystem, `Subsystem: ${shortName}`)));
    angle += RING_GAP;
  }
  // One tab stop for the whole crust; arrow keys walk the scallops.
  parts.get(`ext:${ringOrder[0]}`).setAttribute('tabindex', '0');
  crust.addEventListener('keydown', event => {
    const move = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    const current = event.target.closest('[data-ext]')?.dataset.ext;
    if (!move || !current) return;
    event.preventDefault(); event.stopPropagation();
    const next = parts.get(`ext:${ringOrder[(ringOrder.indexOf(current) + move + total) % total]}`);
    parts.get(`ext:${current}`).setAttribute('tabindex', '-1');
    next.setAttribute('tabindex', '0');
    next.focus();
  });

  const outer = svg('g', { class: 'arch-outer' });
  for (const [id, box] of Object.entries(BOXES)) {
    const group = svg('g', { class: `arch-box kind-${box.kind}` },
      svg('rect', { x: box.x - box.w / 2, y: box.y - box.h / 2, width: box.w, height: box.h, rx: 12 }),
      svg('text', { x: box.x, y: box.y + 6, text: box.label }));
    outer.append(register(`outer:${id}`, pressable(group, 'outer', id, box.label)));
  }
  const tarts = svg('g', { class: 'arch-box arch-tarts' });
  tarts.append(svg('rect', { class: 'arch-hit', x: 832, y: 660, width: 196, height: 104, rx: 12 }));
  for (const [role, x] of SUBAGENTS.tarts) {
    tarts.append(svg('g', { class: `arch-tart tart-${role}` },
      svg('circle', { class: 'arch-tart-crust', cx: x, cy: 692, r: 22 }),
      svg('circle', { class: 'arch-tart-filling', cx: x, cy: 692, r: 13 }),
      svg('text', { class: 'arch-tart-role', x, y: 732, text: role })));
  }
  tarts.append(svg('text', { x: SUBAGENTS.x, y: 757, text: 'Subagents' }));
  outer.append(register('outer:subagents', pressable(tarts, 'outer', 'subagents', 'Subagents')));

  const rat = svg('image', { class: 'arch-rat', href: 'assets/rat-small.svg', width: 54, height: 47, 'aria-hidden': 'true' });
  root.append(lines, filling, hub, turn, lead, crust, names, outer, rat);
  root.addEventListener('click', () => onPick(null));

  // Camera and rat share one frame loop, which only runs while something is moving.
  let view = [...WORLD];
  let home = WORLD;
  let focused = false;
  let framing = WORLD;
  let camera = null;
  let ratPosition = polar(FILLING.rat, 135);
  let ratMove = null;
  let lapping = false;
  let lapAngle = 135;
  let last = 0;
  let frame = 0;

  // Framed on the pie alone, the parts around it are hidden so none is cut in half.
  const frameOn = box => { framing = box; root.classList.toggle('is-pie-only', box === PIE_ONLY); zoom(box); };
  const draw = () => {
    root.setAttribute('viewBox', view.map(n => n.toFixed(1)).join(' '));
    rat.setAttribute('x', (ratPosition[0] - 27).toFixed(1));
    rat.setAttribute('y', (ratPosition[1] - 23).toFixed(1));
  };
  const tick = now => {
    const elapsed = Math.min(64, now - (last || now));
    last = now;
    if (camera) {
      const t = Math.min(1, (now - camera.start) / 600);
      view = camera.from.map((value, i) => value + (camera.to[i] - value) * ease(t));
      if (t === 1) camera = null;
    }
    if (ratMove) {
      const t = Math.min(1, (now - ratMove.start) / 600);
      ratPosition = ratMove.from.map((value, i) => value + (ratMove.to[i] - value) * ease(t));
      if (t === 1) ratMove = null;
    } else if (lapping) {
      lapAngle = (lapAngle + elapsed * LAP_DEGREES_PER_MS) % 360;
      ratPosition = polar(FILLING.rat, lapAngle);
    }
    draw();
    frame = camera || ratMove || lapping ? requestAnimationFrame(tick) : 0;
    if (!frame) last = 0;
  };
  const run = () => { if (!frame) frame = requestAnimationFrame(tick); };

  function zoom(to) {
    if (reducedMotion()) { view = [...to]; camera = null; draw(); return; }
    camera = { from: [...view], to: [...to], start: performance.now() };
    run();
  }

  const sizes = new ResizeObserver(() => {
    const narrow = root.clientWidth > 0 && root.clientWidth < 620;
    const next = narrow ? PIE_ONLY : WORLD;
    if (next !== home) { home = next; if (!focused) frameOn(home); }
  });
  sizes.observe(root);

  function show({ selected, lens }) {
    const on = new Set();
    lead.setAttribute('d', '');
    for (const node of parts.values()) node.classList.remove('is-on', 'is-selected');
    const linesTouching = id => EDGES.filter(edge => edge.from === id || edge.to === id)
      .forEach(edge => { on.add(`edge:${edge.from}>${edge.to}`); on.add(`outer:${edge.from}`).add(`outer:${edge.to}`).add(`stage:${edge.from}`).add(`stage:${edge.to}`); });
    const lightExtension = item => on.add(`ext:${item.id}`).add(`group:${item.subsystem}`);

    if (selected?.kind === 'ext') {
      const item = data.extensionIndex[selected.id];
      lightExtension(item);
      on.add(`stage:${item.stage}`);
      const target = SLICES.find(([id]) => id === item.stage)[1];
      // From the scallop to its stage, bowing round the filling the short way.
      const from = scallopAngle.get(item.id);
      const turnTo = ((target - from) % 360 + 540) % 360 - 180;
      lead.setAttribute('d', `M${polar(CRUST.inner, from).join(' ')}Q${polar(188, from + turnTo / 2).join(' ')} ${polar(178, target).join(' ')}`);
    } else if (selected?.kind === 'stage') {
      on.add(`stage:${selected.id}`);
      data.extensions.filter(item => item.stage === selected.id).forEach(lightExtension);
      linesTouching(selected.id);
    } else if (selected?.kind === 'outer') {
      on.add(`outer:${selected.id}`);
      linesTouching(selected.id);
    } else if (lens !== 'all') {
      on.add(`group:${lens}`);
      for (const item of data.extensions.filter(entry => entry.subsystem === lens)) { lightExtension(item); on.add(`stage:${item.stage}`); }
      for (const id of LENS_REACHES[lens]) {
        on.add(`outer:${id}`);
        EDGES.filter(edge => edge.from === id || edge.to === id).forEach(edge => on.add(`edge:${edge.from}>${edge.to}`));
      }
    }
    root.classList.toggle('is-filtering', on.size > 0);
    for (const key of on) parts.get(key)?.classList.add('is-on');
    if (selected) parts.get(`${selected.kind === 'group' ? 'group' : selected.kind}:${selected.id}`)?.classList.add('is-selected');
  }

  // The tour: move the camera to one part and send the rat there.
  function visit(id) {
    const node = parts.get(`stage:${id}`) || parts.get(`outer:${id}`);
    focused = true;
    const box = node.getBBox();
    const slice = SLICES.find(([name]) => name === id);
    const target = slice ? polar(FILLING.rat, slice[1]) : [box.x + box.width / 2, box.y - 16];
    // The camera closes in on a stage of the loop and pulls back for the parts around it.
    frameOn(slice ? PIE_ONLY : WORLD);
    lapping = false;
    if (reducedMotion()) { ratPosition = target; ratMove = null; draw(); return; }
    ratMove = { from: [...ratPosition], to: target, start: performance.now() };
    run();
  }

  function overview() {
    focused = false;
    frameOn(home);
    lapping = !reducedMotion();
    if (lapping) run(); else draw();
  }

  function stop() {
    cancelAnimationFrame(frame);
    frame = 0; last = 0; camera = null; ratMove = null; lapping = false;
  }

  draw();
  return { element: root, show, visit, overview, stop };
}
