export function el(tag, attrs, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (v === true) n.setAttribute(k, '');
    else n.setAttribute(k, v);
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    n.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return n;
}

export function clear(node) {
  while (node.firstChild) node.firstChild.remove();
  return node;
}

export function toast(message, kind = 'ok') {
  const t = el('div', { class: `toast ${kind === 'ok' ? '' : 'bad'}` }, message);
  document.getElementById('toasts').append(t);
  setTimeout(() => t.remove(), kind === 'ok' ? 4000 : 8000);
}

/** Resolves to null when cancelled; otherwise true, or the typed text when an input is requested. */
export function confirmDialog({ title, body, confirmLabel = 'Confirm', danger = false, input = null }) {
  return new Promise((resolve) => {
    const field = input
      ? el('input', { class: 'field', type: 'text', placeholder: input.placeholder || '', maxlength: input.maxlength || 200, 'aria-label': input.label })
      : null;
    const dlg = el(
      'dialog',
      { class: 'dlg' },
      el(
        'form',
        { method: 'dialog' },
        el('h2', {}, title),
        body ? el('p', {}, body) : null,
        field,
        el(
          'div',
          { class: 'dlg-actions' },
          el('button', { class: 'btn', type: 'button', onclick: () => dlg.close('cancel') }, 'Cancel'),
          el('button', { class: `btn ${danger ? 'danger-solid' : 'primary'}`, type: 'submit', value: 'ok' }, confirmLabel),
        ),
      ),
    );
    dlg.addEventListener('close', () => {
      const ok = dlg.returnValue === 'ok';
      dlg.remove();
      resolve(ok ? (field ? field.value.trim() : true) : null);
    });
    document.body.append(dlg);
    dlg.showModal();
    if (field) field.focus();
  });
}

export function formatDuration(sec) {
  if (sec == null) return 'Unknown';
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d) return `${d}d ${h}h`;
  if (h) return `${h}h ${m}m`;
  if (m) return `${m}m ${sec % 60}s`;
  return `${sec}s`;
}

export function timeAgo(iso) {
  if (!iso) return 'Never';
  const sec = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (sec < 60) return 'Just now';
  if (sec < 3600) return `${Math.floor(sec / 60)} min ago`;
  if (sec < 86400) return `${Math.floor(sec / 3600)} h ago`;
  if (sec < 86400 * 60) return `${Math.floor(sec / 86400)} days ago`;
  return new Date(iso).toLocaleDateString();
}

/** Like parent.append, but skips null/false entries so conditional children do not print "null". */
export function add(parent, ...kids) {
  parent.append(...kids.flat().filter((k) => k != null && k !== false));
  return parent;
}
