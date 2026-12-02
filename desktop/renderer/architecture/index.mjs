// "How YunusPi works": a full-window dialog with the map, a guided tour and the processes view.
import * as data from './map-data.mjs';
import { el, reducedMotion } from './dom.mjs';
import { createPie } from './pie.mjs';
import { createWhere } from './where.mjs';
import { createLayers } from './layers.mjs';
import { renderPanel } from './panel.mjs';
import { RING } from './pie-geometry.mjs';

const TABS = [['pie', 'The pie'], ['ask', 'One ask'], ['layers', 'Layers'], ['where', 'Where it runs']];
const STEP_MS = 6500;

export function createArchitecture() {
  let view = null;
  let opener = null;

  function build() {
    const state = { tab: 'pie', selected: null, lens: 'all', layer: null, step: 0, playing: false };
    let timer = 0;

    const pie = createPie(data, {
      onPick: pick,
      onHover: (item, event) => {
        hover.textContent = item ? item.name : '';
        if (!item) return;
        const area = hover.parentElement.getBoundingClientRect();
        hover.style.left = `${Math.max(4, Math.min(event.clientX - area.left + 14, area.width - 170))}px`;
        hover.style.top = `${Math.max(4, event.clientY - area.top - 34)}px`;
      },
    });
    const where = createWhere(data);
    const layers = createLayers(data, { onPick: id => { state.layer = id; draw(); } });
    const panel = el('aside', { class: 'arch-panel', id: 'arch-panel', 'aria-live': 'polite' });
    const hover = el('output', { class: 'arch-hover' });

    const tabs = TABS.map(([id, label]) => el('button', { type: 'button', role: 'tab', id: `arch-tab-${id}`, 'aria-controls': 'arch-view', 'data-arch-tab': id, text: label, onclick: () => setTab(id) }));
    const tabList = el('div', {
      class: 'arch-tabs', role: 'tablist',
      onkeydown: event => {
        const at = TABS.findIndex(([id]) => id === state.tab);
        const to = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: TABS.length - 1 }[event.key];
        if (to === undefined) return;
        event.preventDefault();
        const tab = tabs[(to + TABS.length) % TABS.length];
        setTab(tab.dataset.archTab);
        tab.focus();
      },
    }, tabs);
    const lenses = el('div', { class: 'arch-lenses', role: 'group', 'aria-label': 'Show one subsystem' },
      [['all', 'Everything'], ...RING].map(([id, label]) =>
        el('button', { type: 'button', 'data-lens': id, text: label, onclick: () => { state.lens = id; state.selected = null; draw(); } })));

    const previous = el('button', { type: 'button', id: 'arch-prev', text: 'Back', onclick: () => go(state.step - 1) });
    const play = el('button', { type: 'button', id: 'arch-play', class: 'primary-button', onclick: () => setPlaying(!state.playing) });
    const next = el('button', { type: 'button', id: 'arch-next', text: 'Next', onclick: () => go(state.step + 1) });
    const count = el('span', { id: 'arch-step' });
    const ticks = data.tour.map((step, index) => el('button', { type: 'button', class: 'arch-tick', 'aria-label': `Step ${index + 1}: ${step.title}`, onclick: () => go(index) }));
    const tourBar = el('div', { class: 'arch-tour' }, previous, play, next, el('div', { class: 'arch-ticks' }, ticks), count);

    const stage = el('div', { class: 'arch-stage' }, pie.element, hover);
    const map = el('div', { class: 'arch-main' }, stage, lenses, tourBar);
    const body = el('div', { class: 'arch-body', id: 'arch-view', role: 'tabpanel' }, map, layers.element, panel, where.element);
    const dialog = el('dialog', { id: 'architecture', class: 'architecture', 'aria-labelledby': 'arch-title' },
      el('header', { class: 'arch-head' },
        el('h1', { id: 'arch-title', text: 'How YunusPi works' }),
        tabList,
        el('button', { type: 'button', id: 'arch-close', 'aria-label': 'Close', text: 'Close', onclick: () => dialog.close() })),
      body);

    function pick(selected) {
      hover.textContent = '';
      if (state.tab === 'ask') setPlaying(false);
      if (selected && state.tab !== 'pie') setTab('pie');
      if (selected?.kind === 'group') { state.lens = selected.id; state.selected = null; }
      else { state.selected = selected; if (selected) state.lens = 'all'; }
      draw();
    }

    function draw() {
      const tour = state.tab === 'ask';
      for (const tab of tabs) {
        const chosen = tab.dataset.archTab === state.tab;
        tab.setAttribute('aria-selected', String(chosen));
        tab.tabIndex = chosen ? 0 : -1;
      }
      body.setAttribute('aria-labelledby', `arch-tab-${state.tab}`);
      const browsing = state.tab === 'pie' && (Boolean(state.selected) || state.lens !== 'all');
      pie.element.classList.toggle('is-browsing', browsing); // the rat steps aside while you look at a part
      dialog.dataset.detail = browsing || tour || (state.tab === 'layers' && state.layer) ? 'some' : 'none';
      for (const button of lenses.children) button.setAttribute('aria-pressed', String(button.dataset.lens === state.lens));
      dialog.dataset.tab = state.tab;
      if (state.tab === 'where') return;
      if (state.tab === 'layers') {
        layers.show(state.layer);
        renderPanel(panel, data, state, { pick, tab: setTab });
        return;
      }
      const node = tour ? data.tour[state.step].node : null;
      pie.show(tour ? { selected: { kind: data.stageIndex[node] ? 'stage' : 'outer', id: node }, lens: 'all' } : state);
      renderPanel(panel, data, state, { pick, tab: setTab });
      if (tour) {
        pie.visit(node);
        count.textContent = `${state.step + 1} of ${data.tour.length}`;
        previous.disabled = state.step === 0;
        next.disabled = state.step === data.tour.length - 1;
        ticks.forEach((tick, index) => tick.setAttribute('aria-current', index === state.step ? 'step' : 'false'));
        if (dialog.open && !dialog.contains(document.activeElement)) play.focus(); // a button just went disabled
      }
    }

    function setPlaying(playing) {
      const end = data.tour.length - 1;
      clearTimeout(timer);
      if (playing && state.step >= end) { state.step = 0; draw(); }
      state.playing = playing;
      play.textContent = playing ? 'Pause' : state.step >= end ? 'Again' : 'Play';
      if (!playing) return;
      timer = setTimeout(() => {
        state.step += 1;
        draw();
        setPlaying(state.step < end);
      }, STEP_MS);
    }

    function go(step) {
      state.step = Math.max(0, Math.min(data.tour.length - 1, step));
      setPlaying(false);
      draw();
    }

    function setTab(id) {
      const changed = id !== state.tab;
      state.tab = id;
      if (!changed) return;
      setPlaying(false);
      where.stop();
      if (id === 'where') { pie.stop(); draw(); where.start(); return; }
      if (id === 'layers') { pie.stop(); draw(); return; }
      if (id === 'pie') pie.overview();
      if (id === 'ask') { state.step = 0; state.selected = null; setPlaying(!reducedMotion()); }
      draw();
    }

    dialog.addEventListener('keydown', event => {
      event.stopPropagation(); // shortcuts of the session underneath stay quiet
      if (state.tab !== 'ask' || event.target.closest('.arch-tabs, summary, [role="button"]')) return;
      if (event.key === 'ArrowRight') { event.preventDefault(); go(state.step + 1); }
      if (event.key === 'ArrowLeft') { event.preventDefault(); go(state.step - 1); }
      if (event.key === ' ' && !event.target.closest('button')) { event.preventDefault(); setPlaying(!state.playing); }
    });
    dialog.addEventListener('close', () => {
      setPlaying(false);
      pie.stop();
      where.stop();
      if (opener?.isConnected) opener.focus();
    });
    document.body.append(dialog);
    setPlaying(false);

    return {
      dialog,
      show() {
        dialog.showModal();
        if (state.tab === 'where') where.start();
        else if (state.tab === 'pie') pie.overview();
        draw();
        tabs.find(tab => tab.dataset.archTab === state.tab).focus();
      },
    };
  }

  return {
    get isOpen() { return !!view?.dialog.open; },
    open(from = document.activeElement) {
      view ||= build();
      if (view.dialog.open) return;
      opener = from instanceof HTMLElement ? from : document.activeElement;
      view.show();
    },
    close() { view?.dialog.close(); },
  };
}
