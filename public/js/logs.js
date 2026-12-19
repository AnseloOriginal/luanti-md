import { el } from './dom.js';

const MAX_LINES = 2000;

function level(line) {
  if (/\bERROR\[/.test(line) || /\bERROR:/.test(line)) return 'error';
  if (/\bWARNING\[/.test(line) || /\bWARNING:/.test(line)) return 'warn';
  return 'info';
}

export default {
  id: 'logs',
  label: 'Logs',
  mount(root, ctx) {
    let all = []; // { text, level }
    let es = null;
    let stopped = false;

    const filter = el('input', { class: 'field log-filter', type: 'search', placeholder: 'Filter lines', 'aria-label': 'Filter log lines' });
    const levelSel = el(
      'select',
      { class: 'field log-level', 'aria-label': 'Minimum level' },
      el('option', { value: 'info' }, 'All messages'),
      el('option', { value: 'warn' }, 'Warnings and errors'),
      el('option', { value: 'error' }, 'Errors only'),
    );
    const followBox = el('input', { type: 'checkbox', id: 'follow', checked: true });
    const state = el('span', { class: 'log-state' }, 'Connecting');
    const view = el('div', { class: 'log', role: 'log', 'aria-live': 'off', tabindex: '0', 'aria-label': 'Server log' });

    const rank = { info: 0, warn: 1, error: 2 };
    const matches = (e) => rank[e.level] >= rank[levelSel.value] && (!filter.value || e.text.toLowerCase().includes(filter.value.toLowerCase()));
    const row = (e) => el('div', { class: `log-line ${e.level}` }, e.text || ' ');

    function scrollDown() {
      if (followBox.checked) view.scrollTop = view.scrollHeight;
    }

    function renderAll() {
      view.replaceChildren(...all.filter(matches).map(row));
      scrollDown();
    }

    function add(lines) {
      const entries = lines.map((text) => ({ text, level: level(text) }));
      all = all.concat(entries).slice(-MAX_LINES);
      const frag = document.createDocumentFragment();
      for (const e of entries) if (matches(e)) frag.append(row(e));
      view.append(frag);
      while (view.childElementCount > MAX_LINES) view.firstElementChild.remove();
      scrollDown();
    }

    view.addEventListener('scroll', () => {
      followBox.checked = view.scrollHeight - view.scrollTop - view.clientHeight < 24;
    });
    filter.addEventListener('input', renderAll);
    levelSel.addEventListener('change', renderAll);

    root.append(
      el(
        'div',
        { class: 'log-bar' },
        filter,
        levelSel,
        el('label', { class: 'check', for: 'follow' }, followBox, 'Follow new lines'),
        el('button', { class: 'btn small', type: 'button', onclick: () => { all = []; renderAll(); } }, 'Clear view'),
        state,
      ),
      view,
    );

    function connect() {
      if (stopped) return;
      es = new EventSource(`/api/servers/${ctx.server.id}/logs/stream`);
      es.addEventListener('init', (ev) => {
        all = [];
        view.replaceChildren();
        state.textContent = 'Live';
        add(JSON.parse(ev.data).lines);
        followBox.checked = true;
        scrollDown();
      });
      es.addEventListener('lines', (ev) => add(JSON.parse(ev.data).lines));
      es.addEventListener('reset', () => add(['--- log file was rotated or cleared ---']));
      es.onerror = () => {
        state.textContent = 'Disconnected, retrying';
        if (es.readyState === EventSource.CLOSED) {
          // The server refused the stream (no log file configured, or signed out).
          fetch(`/api/servers/${ctx.server.id}/logs?lines=1`, { headers: { 'X-Requested-With': 'ldm' } })
            .then((r) => r.json())
            .then((d) => { if (d.error) state.textContent = d.error; })
            .catch(() => {});
        }
      };
    }
    connect();

    return {
      update() {},
      destroy() {
        stopped = true;
        if (es) es.close();
      },
    };
  },
};
