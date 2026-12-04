// "How YunusPi works": a text guide. No mascots, pies or diagrams: the parts,
// the files behind them and the two process models are listed in place.
import * as data from './map-data.mjs';
import { el } from './dom.mjs';

const TRIP = [
  ['You ask', 'You type a message in the composer. A command-line run hands the text straight to core.'],
  ['The window sends it', 'The renderer passes the text and any images through the preload bridge; it has no direct file or model access.'],
  ['The main process routes it', 'The main process owns the window, the session list and the on-disk store, and writes the text to that session\'s worker.'],
  ['The worker calls the model', 'The session worker builds context, calls the provider and streams the reply back.'],
  ['Tools run under limits', 'Tools run from inside the worker, under their own limits and the extension hooks.'],
  ['Events return', 'The worker writes one JSON event per line; the main process forwards them through the bridge.'],
  ['The page draws it', 'The renderer folds the events into the conversation you are reading.'],
];

const files = list => list?.length
  ? el('ul', { class: 'arch-files' }, list.map(file => el('li', {}, el('code', { class: 'name', text: file }))))
  : [];

const section = (id, title, ...children) =>
  el('section', { class: 'arch-section', id: `arch-${id}` },
    el('h2', { text: title }), ...children);

export function createArchitecture() {
  let view = null;
  let opener = null;

  function build() {
    const stages = data.stages.map(stage => el('article', { class: 'arch-entry' },
      el('h3', { text: stage.label }),
      stage.package && el('p', { class: 'arch-package', text: stage.package }),
      el('p', { text: stage.description }),
      files(stage.files)));

    const extensions = data.subsystems.map(group => {
      const members = data.extensions.filter(item => item.subsystem === group.id);
      return el('article', { class: 'arch-entry' },
        el('h3', { text: group.name }),
        el('p', { class: 'arch-note', text: group.summary }),
        el('ul', { class: 'arch-parts' }, members.map(item =>
          el('li', {}, el('strong', { text: item.name }), el('span', { text: item.line }), files(item.files)))));
    });

    const layers = data.layers.map(layer => el('article', { class: 'arch-entry' },
      el('h3', { text: layer.label }),
      layer.package && el('p', { class: 'arch-package', text: layer.package }),
      el('p', { text: layer.detail }),
      files(layer.files)));

    const processes = data.platforms.processes.nodes.map(node => el('article', { class: 'arch-entry' },
      el('h3', { text: node.label }),
      el('p', { text: node.detail }),
      files(node.files)));

    const installList = items => el('ul', { class: 'arch-parts' }, items.map(item =>
      el('li', {}, el('span', { text: item.text }), files(item.files))));

    const dialog = el('dialog', { id: 'architecture', class: 'architecture', 'aria-labelledby': 'arch-title' },
      el('header', { class: 'arch-head' },
        el('h1', { id: 'arch-title', text: 'How YunusPi works' }),
        el('button', { type: 'button', id: 'arch-close', 'aria-label': 'Close', text: 'Close', onclick: () => dialog.close() })),
      el('div', { class: 'arch-body', id: 'arch-panel' },
        el('article', { class: 'arch-doc' },
          el('p', { class: 'arch-intro', text: 'One core, two front ends. The desktop window and the command line are two ways in; the same packages run underneath. Sessions combine one independent observer, project memory, local inference and bounded subagents.' }),

          section('loop', 'The loop', stages),
          section('ask', 'One ask, step by step',
            el('ol', { class: 'arch-trip' }, TRIP.map(([title, text]) => el('li', {}, el('strong', { text: title }), el('span', { text }))))),
          section('extensions', 'Extensions', extensions),
          section('layers', 'Layers', layers),
          section('where', 'Where it runs',
            el('p', { class: 'arch-note', text: data.platforms.processes.summary }),
            el('div', { class: 'arch-entries' }, processes),
            el('p', { class: 'arch-note', text: data.platforms.install.summary }),
            el('div', { class: 'arch-columns' },
              el('div', {}, el('h3', { text: 'On Linux' }), installList(data.platforms.install.linux)),
              el('div', {}, el('h3', { text: 'On Windows' }), installList(data.platforms.install.windows))),
            el('h3', { text: 'On both' }),
            installList(data.platforms.install.shared),
            el('h3', { text: 'Differences' }),
            el('ul', { class: 'arch-parts' }, data.platforms.install.differences.map(text => el('li', {}, el('span', { text }))))))));

    dialog.addEventListener('close', () => { if (opener?.isConnected) opener.focus(); });
    document.body.append(dialog);
    return dialog;
  }

  return {
    get isOpen() { return !!view?.open; },
    open(from = document.activeElement) {
      view ||= build();
      if (view.open) return;
      opener = from instanceof HTMLElement ? from : document.activeElement;
      view.showModal();
      view.querySelector('.arch-body').scrollTop = 0;
      view.querySelector('#arch-close').focus();
    },
    close() { view?.close(); },
  };
}
