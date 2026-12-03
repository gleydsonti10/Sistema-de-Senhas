export const $ = (sel, el = document) => el.querySelector(sel);
export const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];

export function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

/** Chamada à API. Lança Error com a mensagem do servidor em caso de falha. */
export async function api(caminho, { metodo = 'GET', corpo, token } = {}) {
  const headers = {};
  if (corpo !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const r = await fetch(`/api${caminho}`, {
    method: metodo,
    headers,
    body: corpo !== undefined ? JSON.stringify(corpo) : undefined,
  });
  const dados = r.status === 204 ? null : await r.json().catch(() => null);
  if (!r.ok) {
    const e = new Error(dados?.erro || `Erro ${r.status}`);
    e.status = r.status;
    throw e;
  }
  return dados;
}

let toastTimer;
export function toast(msg, erro = false) {
  let el = $('#toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast';
    document.body.append(el);
  }
  el.textContent = msg;
  el.className = erro ? 'erro' : '';
  el.classList.remove('oculto');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('oculto'), erro ? 5000 : 2500);
}

export function fmtDuracao(ms) {
  if (ms == null) return '—';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}min ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}min`;
}

export const fmtHora = (ms) => (ms ? new Date(ms).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '—');

export const tipoTag = (tipo) =>
  tipo === 'PREF' ? '<span class="tag pref">Preferencial</span>' : '<span class="tag geral">Geral</span>';

/** Socket.IO (script /socket.io/socket.io.js precisa estar carregado na página). */
export function conectarSocket() {
  // eslint-disable-next-line no-undef
  return io({ transports: ['websocket', 'polling'] });
}

/** Lê os campos de um <form> como objeto (checkbox -> boolean). */
export function lerForm(form) {
  const o = {};
  for (const el of form.elements) {
    if (!el.name) continue;
    if (el.type === 'checkbox') {
      if (el.dataset.lista) (o[el.name] ??= []).push(...(el.checked ? [Number(el.value)] : []));
      else o[el.name] = el.checked;
    } else {
      o[el.name] = el.value;
    }
  }
  return o;
}
