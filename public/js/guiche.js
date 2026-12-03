import { $, api, esc, toast, fmtDuracao, fmtHora, tipoTag, conectarSocket, lerForm } from './common.js';

const CHAVE = 'senhas.guiche.token';
let token = localStorage.getItem(CHAVE);
let estado = null;
let ocupado = false;

async function chamarApi(caminho, opts = {}) {
  try {
    return await api(caminho, { ...opts, token });
  } catch (e) {
    if (e.status === 401 || e.status === 403) sairLocal();
    throw e;
  }
}

function sairLocal() {
  token = null;
  localStorage.removeItem(CHAVE);
  mostrarLogin();
}

async function mostrarLogin() {
  $('#tela-atendimento').classList.add('oculto');
  $('#tela-login').classList.remove('oculto');
  try {
    const guiches = await api('/guiches');
    const anterior = localStorage.getItem('senhas.guiche.ultimo');
    $('#sel-guiche').innerHTML = guiches
      .map((g) => `<option value="${g.id}" ${String(g.id) === anterior ? 'selected' : ''}>${esc(g.nome)}</option>`).join('');
  } catch (e) {
    toast(e.message, true);
  }
}

$('#form-login').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const dados = lerForm(ev.target);
  try {
    const r = await api('/auth/login', { metodo: 'POST', corpo: dados });
    token = r.token;
    localStorage.setItem(CHAVE, token);
    localStorage.setItem('senhas.guiche.ultimo', dados.guicheId);
    ev.target.reset();
    await atualizar();
  } catch (e) {
    toast(e.message, true);
  }
});

$('#sair').addEventListener('click', async () => {
  await api('/auth/logout', { metodo: 'POST', token }).catch(() => {});
  sairLocal();
});

function render() {
  const e = estado;
  $('#tela-login').classList.add('oculto');
  $('#tela-atendimento').classList.remove('oculto');
  $('#titulo').textContent = e.guiche.nome;
  document.title = `${e.guiche.nome} · Lerote Senhas`;
  $('#usuario-nome').textContent = e.usuario.nome;

  const a = e.atual;
  $('#atual-codigo').textContent = a ? a.codigo : '—';
  $('#atual-info').innerHTML = a
    ? `${tipoTag(a.tipo)} ${esc(a.setor)} · chamada às ${fmtHora(a.chamadaEm)}${a.chamadas > 1 ? ` · ${a.chamadas}x` : ''}`
    : 'Nenhuma senha em atendimento';

  $('#btn-chamar').disabled = ocupado || Boolean(a) || e.aguardando.length === 0;
  $('#btn-rechamar').disabled = ocupado || !a;
  $('#btn-ausente').disabled = ocupado || !a;
  $('#btn-finalizar').disabled = ocupado || !a;

  $('#fila-qtd').textContent = e.aguardando.length;
  $('#fila-setores').textContent = e.setores.length
    ? `Setores: ${e.setores.map((s) => s.nome).join(', ')}`
    : 'Este guichê não atende nenhum setor ativo. Configure no Admin.';
  const agora = Date.now();
  $('#fila').innerHTML = e.aguardando.map((s) => `
    <li class="${s.id === e.proximaId ? 'proxima' : ''}">
      <span class="cod">${esc(s.codigo)}</span>
      ${tipoTag(s.tipo)}
      <span class="muted">${esc(s.setor_nome)}</span>
      <span class="esp">${s.id === e.proximaId ? '<b>próxima</b> · ' : ''}${fmtDuracao(agora - s.criada_em)}</span>
      <button class="pequeno secundario" data-chamar="${s.id}" ${a || ocupado ? 'disabled' : ''}>Chamar</button>
    </li>`).join('') || '<li class="muted">Ninguém aguardando.</li>';
}

async function atualizar() {
  if (!token) return mostrarLogin();
  try {
    estado = await chamarApi('/guiche/estado');
    render();
  } catch (e) {
    if (e.status !== 401 && e.status !== 403) toast(e.message, true);
  }
}

async function acao(caminho, corpo) {
  if (ocupado) return;
  ocupado = true;
  render();
  try {
    estado = await chamarApi(caminho, { metodo: 'POST', corpo: corpo ?? {} });
  } catch (e) {
    toast(e.message, true);
  } finally {
    ocupado = false;
    await atualizar();
  }
}

$('#btn-chamar').addEventListener('click', () => acao('/guiche/chamar'));
$('#btn-rechamar').addEventListener('click', () => acao('/guiche/rechamar'));
$('#btn-finalizar').addEventListener('click', () => acao('/guiche/finalizar'));
$('#btn-ausente').addEventListener('click', () => {
  if (confirm(`Marcar ${estado.atual.codigo} como "não compareceu"?`)) acao('/guiche/ausente');
});
$('#fila').addEventListener('click', (ev) => {
  const b = ev.target.closest('button[data-chamar]');
  if (b) acao('/guiche/chamar', { senhaId: Number(b.dataset.chamar) });
});

// Atalhos: F2 chama a próxima, F4 rechama, F8 finaliza
document.addEventListener('keydown', (ev) => {
  if (!estado || $('#tela-atendimento').classList.contains('oculto')) return;
  const mapa = { F2: '#btn-chamar', F4: '#btn-rechamar', F8: '#btn-finalizar' };
  const btn = mapa[ev.key] && $(mapa[ev.key]);
  if (btn) { ev.preventDefault(); if (!btn.disabled) btn.click(); }
});

// Tempo real: qualquer mudança na fila atualiza a tela
let pendente = null;
const socket = conectarSocket();
socket.on('fila', () => {
  clearTimeout(pendente);
  pendente = setTimeout(() => { if (token && !ocupado) atualizar(); }, 150);
});
socket.on('connect', () => { if (token) atualizar(); });
setInterval(() => { if (estado && token) render(); }, 30000); // atualiza tempos de espera

atualizar();
