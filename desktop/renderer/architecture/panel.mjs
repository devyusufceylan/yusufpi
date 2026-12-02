// The side panel: what the chosen part does and which files implement it.
import { el } from './dom.mjs';

const code = files => files?.length
  ? [el('h3', { text: 'Code' }), el('ul', { class: 'arch-files' }, files.map(file => el('li', {}, el('code', { class: 'name', text: file }))))]
  : [];

export function renderPanel(target, data, state, actions) {
  const pick = (kind, id, label) => el('button', { type: 'button', class: 'arch-link', text: label, onclick: () => actions.pick({ kind, id }) });
  const extensionList = items => el('ul', { class: 'arch-parts' }, items.map(item => el('li', {}, pick('ext', item.id, item.name))));
  const subsystem = id => data.subsystems.find(entry => entry.id === id);
  const content = [];

  if (state.tab === 'ask') {
    const step = data.tour[state.step];
    content.push(el('h2', { text: step.title }), el('p', { text: step.text }), ...code(step.files));
  } else if (state.tab === 'layers') {
    const layer = data.layers.find(entry => entry.id === state.layer);
    if (layer) content.push(el('h2', { text: layer.label }), el('p', { text: layer.detail }), ...code(layer.files));
    else content.push(
      el('h2', { text: 'One core, two front ends' }),
      el('p', { text: 'The desktop window and the command line are two ways in. Under them the same packages run. Pick a layer to see what it does.' }),
      el('button', { type: 'button', class: 'primary-button arch-follow', text: 'Open the pie', onclick: () => actions.tab('pie') }));
  } else if (state.selected?.kind === 'ext') {
    const item = data.extensionIndex[state.selected.id];
    content.push(
      el('h2', { text: item.name }),
      el('p', { text: item.line }),
      el('dl', {},
        el('dt', { text: 'Part of' }), el('dd', {}, pick('group', item.subsystem, subsystem(item.subsystem).name)),
        el('dt', { text: 'Works at' }), el('dd', {}, pick('stage', item.stage, data.stageIndex[item.stage].label))),
      ...code(item.files));
  } else if (state.selected?.kind === 'stage') {
    const stage = data.stageIndex[state.selected.id];
    const here = data.extensions.filter(item => item.stage === stage.id);
    content.push(el('h2', { text: stage.label }), el('p', { text: stage.description }));
    if (here.length) content.push(el('h3', { text: 'Extensions here' }), extensionList(here));
    content.push(...code(stage.files));
  } else if (state.selected?.kind === 'outer') {
    const node = data.nodeIndex[state.selected.id];
    content.push(el('h2', { text: node.label }), el('p', { text: node.detail }), ...code(node.files));
  } else if (state.lens !== 'all') {
    const group = subsystem(state.lens);
    content.push(el('h2', { text: group.name }), el('p', { text: group.summary }),
      extensionList(data.extensions.filter(item => item.subsystem === group.id)));
  } else {
    content.push(
      el('h2', { text: 'Your ask goes round' }),
      el('p', { text: 'It goes through the filling clockwise: context, model, tools, result, and round again until the answer is ready. What you send meanwhile joins the next round, unless you queue it for after.' }),
      el('p', { text: 'Each scallop of the crust is an extension that hooks into that loop; the pale ones are off unless you turn them on. Pick any part to see what it does.' }),
      el('button', { type: 'button', class: 'primary-button arch-follow', text: 'Follow one ask', onclick: () => actions.tab('ask') }),
      el('details', { class: 'arch-everything' },
        el('summary', { text: 'Every part as a list' }),
        el('h3', { text: 'The loop' }),
        el('ul', { class: 'arch-parts' }, data.stages.map(stage => el('li', {}, pick('stage', stage.id, stage.label)))),
        data.subsystems.map(group => [el('h3', { text: group.name }), extensionList(data.extensions.filter(item => item.subsystem === group.id))])));
  }
  // Keep the keyboard inside the dialog when the pressed button is replaced.
  const held = target.contains(document.activeElement);
  target.replaceChildren(...content);
  if (held) {
    const heading = target.querySelector('h2');
    heading.tabIndex = -1;
    heading.focus();
  }
  target.scrollTop = 0;
}
