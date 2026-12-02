export function firstLine(text, limit = 80) {
  if (typeof text !== 'string') return '';
  const line = text.split(/\r?\n/).map(part => part.replace(/\s+/g, ' ').trim()).find(Boolean) ?? '';
  return line.length > limit ? `${line.slice(0, Math.max(0, limit - 1))}…` : line;
}

export function pickCurrent(tops, threshold) {
  if (!tops.length) return -1;
  let current = 0;
  for (let i = 0; i < tops.length && tops[i] <= threshold; i++) current = i;
  return current;
}

// A long session shows numbers only near the ask in view and at both ends; the rest stay as ticks.
export const isNearSlice = (index, current, count, radius = 3) => index === 0 || index === count - 1 || Math.abs(index - current) <= radius;

export function sliceEntries(root) {
  const entries = [];
  for (const node of root.querySelectorAll('.message')) {
    const goal = node.querySelector('.goal-card');
    const bubble = node.querySelector('.user-bubble');
    if (!goal && !bubble) continue;
    const text = goal ? goal.querySelector('.goal-words')?.textContent : bubble.textContent;
    entries.push({ number: entries.length + 1, text: firstLine(text), node });
  }
  return entries;
}

export function initSlices({ scroller, messages, rail, crumb }) {
  if (!scroller || !messages || !rail || !crumb) return { refresh() {}, destroy() {} };
  let entries = [], previous = null, frame = null;
  const refresh = () => {
    entries = sliceEntries(messages);
    const signature = JSON.stringify(entries.map(({ number, text }) => [number, text]));
    if (signature !== previous) {
      previous = signature;
      const buttons = entries.map(({ number, text }, index) => {
        const button = rail.ownerDocument.createElement('button');
        button.type = 'button';
        button.className = 'slice-tick';
        button.textContent = String(number);
        button.title = `Ask ${number}: ${text}`;
        button.setAttribute('aria-label', button.title);
        button.dataset.index = String(index);
        return button;
      });
      rail.replaceChildren(...buttons);
    }
    rail.hidden = entries.length < 2;
    const rect = scroller.getBoundingClientRect();
    // The rail ends where the dock begins, however tall the draft makes the dock.
    rail.style.setProperty('--rail-bottom', `${Math.max(0, Math.round(rail.parentElement.getBoundingClientRect().bottom - rect.bottom))}px`);
    const tops = entries.map(entry => entry.node.getBoundingClientRect().top - rect.top);
    const current = pickCurrent(tops, rect.height / 3);
    for (const [index, button] of Array.from(rail.children).entries()) {
      if (index === current) button.setAttribute('aria-current', 'true');
      else button.removeAttribute('aria-current');
      if (entries.length > 12 && !isNearSlice(index, current, entries.length)) button.dataset.far = 'true';
      else delete button.dataset.far;
    }
    if (current >= 0) {
      const button = rail.children[current];
      if (!rail.hidden) {
        const railRect = rail.getBoundingClientRect(), buttonRect = button.getBoundingClientRect();
        const top = railRect.top + rail.clientTop, bottom = top + rail.clientHeight;
        if (buttonRect.top < top) rail.scrollTop += buttonRect.top - top;
        else if (buttonRect.bottom > bottom) rail.scrollTop += buttonRect.bottom - bottom;
      }
      crumb.textContent = `${entries[current].number} · ${entries[current].text}`;
    } else crumb.textContent = '';
    crumb.hidden = current < 0 || tops[current] >= 0;
  };
  const schedule = () => {
    if (frame !== null) return;
    frame = window.requestAnimationFrame(() => { frame = null; refresh(); });
  };
  const click = event => {
    const button = event.target.closest('button.slice-tick');
    if (!button || !rail.contains(button)) return;
    const entry = entries[Number(button.dataset.index)];
    if (!entry) return;
    const top = entry.node.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    const behavior = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
    scroller.scrollTo({ top: scroller.scrollTop + top - 12, behavior });
  };
  const observer = new MutationObserver(schedule);
  observer.observe(messages, { childList: true, subtree: true });
  const resizer = typeof ResizeObserver === 'function' ? new ResizeObserver(schedule) : null;
  resizer?.observe(scroller);
  rail.addEventListener('click', click);
  scroller.addEventListener('scroll', schedule, { passive: true });
  window.addEventListener('resize', schedule);
  refresh();
  return {
    refresh,
    destroy() {
      observer.disconnect();
      resizer?.disconnect();
      rail.removeEventListener('click', click);
      scroller.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      if (frame !== null) window.cancelAnimationFrame(frame);
    },
  };
}
