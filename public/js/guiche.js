import { $, api, esc, toast, fmtDuracao, fmtHora, tipoTag, conectarSocket, lerForm, ligarAlterarSenha } from './common.js';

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
ligarAlterarSenha($('#alterar-senha'), () => token);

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
    ? `${tipoTag(a.tipo)} ${esc(a.setor)}${a.etapa ? ` · <b>atender: ${esc(a.etapa)}</b>` : ''} · chamada às ${fmtHora(a.chamadaEm)}${a.chamadas > 1 ? ` · ${a.chamadas}x` : ''}`
    : 'Nenhuma senha em atendimento';

  $('#btn-reimprimir').classList.toggle('oculto', !e.reimpressao || !a);
  $('#btn-chamar').disabled = ocupado || Boolean(a) || e.aguardando.length === 0;
  $('#btn-rechamar').disabled = ocupado || !a;
  $('#btn-ausente').disabled = ocupado || !a;
  $('#btn-finalizar').disabled = ocupado || !a;

  $('#fila-qtd').textContent = e.aguardando.length;
  $('#fila-setores').textContent = e.setores.length
    ? `Setores: ${e.setores.map((s) => s.nome).join(', ')}`
    : 'Nenhum setor disponível: este guichê não atende os setores liberados para o seu usuário. Fale com o administrador.';
  const agora = Date.now();
  $('#fila').innerHTML = e.aguardando.map((s) => `
    <li class="${s.id === e.proximaId ? 'proxima' : ''}">
      <span class="cod">${esc(s.codigo)}</span>
      ${tipoTag(s.tipo)}
      ${s.retorno
        ? `<span class="muted"><span class="tag retorno" title="${esc(s.setor_nome)}: 2ª etapa, passa na frente">2ª etapa: ${esc(s.etapa)}</span></span>`
        : `<span class="muted" title="${esc(s.setor_nome)}">${esc(s.etapa ?? s.setor_nome)}</span>`}
      <span class="esp">${s.id === e.proximaId ? '<b>próxima</b>' : ''}${fmtDuracao(agora - s.criada_em)}</span>
      ${e.reimpressao ? `<button class="pequeno secundario icone" data-reimprimir="${s.id}" title="Reimprimir ticket de ${esc(s.codigo)}" aria-label="Reimprimir ticket de ${esc(s.codigo)}"><svg class="i" viewBox="0 0 24 24"><path d="M6 9V2h12v7"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/></svg></button>` : ''}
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
    if (estado.aviso) toast(estado.aviso);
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
  const r = ev.target.closest('button[data-reimprimir]');
  if (r) return reimprimir(Number(r.dataset.reimprimir), r);
  const b = ev.target.closest('button[data-chamar]');
  if (b) acao('/guiche/chamar', { senhaId: Number(b.dataset.chamar) });
});
$('#btn-reimprimir').addEventListener('click', (ev) => reimprimir(estado.atual.id, ev.currentTarget));

// 2ª via do ticket na impressora do totem (ex.: impressora estava sem papel ou desligada)
async function reimprimir(senhaId, botao) {
  botao.disabled = true;
  try {
    const r = await chamarApi('/guiche/reimprimir', { metodo: 'POST', corpo: { senhaId } });
    toast(`2ª via da ${r.codigo} enviada para a impressora.`);
  } catch (e) {
    toast(e.message, true);
  } finally {
    botao.disabled = false;
  }
}

// Atalhos: F2 chama a próxima, F4 rechama, F8 finaliza
document.addEventListener('keydown', (ev) => {
  if (!estado || $('#tela-atendimento').classList.contains('oculto')) return;
  if ($('dialog[open]')) return; // janela aberta (ex.: alterar senha): atalhos desligados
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
