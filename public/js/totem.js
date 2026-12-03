import { $, $$, api, esc, toast, conectarSocket } from './common.js';

const TEMPO_TICKET_MS = 12000;
let dados = null;
let setor = null;
let timerVolta = null;
let emitindo = false;

function mostrar(id) {
  for (const t of ['#tela-setores', '#tela-tipo', '#tela-ticket']) $(t).classList.toggle('oculto', t !== id);
}

async function carregar() {
  try {
    dados = await api('/totem/setores');
  } catch {
    toast('Sem conexão com o servidor. Tentando novamente...', true);
    setTimeout(carregar, 5000);
    return;
  }
  $('#empresa').textContent = dados.empresa;
  $('#lista-setores').innerHTML = dados.setores
    .map((s) => `<button data-id="${s.id}">${esc(s.nome)}</button>`).join('');
  inicio();
}

function inicio() {
  clearTimeout(timerVolta);
  setor = null;
  if (!dados) return;
  if (dados.setores.length === 0) {
    $('#lista-setores').innerHTML = '<p class="sub">Atendimento indisponível no momento.</p>';
    mostrar('#tela-setores');
  } else if (dados.setores.length === 1) {
    escolherSetor(dados.setores[0]);
    $('#voltar').classList.add('oculto');
  } else {
    $('#voltar').classList.remove('oculto');
    mostrar('#tela-setores');
  }
}

function escolherSetor(s) {
  setor = s;
  $('#setor-escolhido').textContent = `${s.nome}: escolha o tipo de atendimento`;
  mostrar('#tela-tipo');
  clearTimeout(timerVolta);
  timerVolta = setTimeout(inicio, 30000); // desistiu no meio
}

async function emitir(tipo) {
  if (emitindo || !setor) return;
  emitindo = true;
  $$('#tela-tipo button').forEach((b) => (b.disabled = true));
  try {
    const r = await api('/totem/senhas', { metodo: 'POST', corpo: { setorId: setor.id, tipo } });
    await mostrarTicket(r);
  } catch (e) {
    toast(e.message, true);
    inicio();
  } finally {
    emitindo = false;
    $$('#tela-tipo button').forEach((b) => (b.disabled = false));
  }
}

async function mostrarTicket({ senha, qr, impressao }) {
  $('#t-setor').textContent = `${senha.setor} · ${senha.tipo === 'PREF' ? 'Preferencial' : 'Geral'}`;
  $('#t-codigo').textContent = senha.codigo;
  $('#t-qr').src = qr;

  let msg = 'Aguarde ser chamado no painel.';
  if (impressao.modo !== 'nenhuma') msg = 'Retire seu ticket impresso e aguarde ser chamado.';
  if (impressao.modo === 'rede' && !impressao.impresso) msg = 'Não foi possível imprimir. Fotografe esta tela ou escaneie o QR code.';
  $('#t-msg-impressao').textContent = msg;
  mostrar('#tela-ticket');

  if (impressao.modo === 'navegador') {
    $('#p-empresa').textContent = dados.empresa;
    $('#p-setor').textContent = `${senha.setor} - ${senha.tipo === 'PREF' ? 'PREFERENCIAL' : 'GERAL'}`;
    $('#p-codigo').textContent = senha.codigo;
    $('#p-data').textContent = new Date(senha.criadaEm).toLocaleString('pt-BR');
    $('#p-msg').textContent = dados.mensagem;
    const img = $('#p-qr');
    img.src = qr;
    await img.decode().catch(() => {});
    // Com o Chrome em --kiosk --kiosk-printing a impressão sai direto, sem diálogo.
    window.print();
  }

  clearTimeout(timerVolta);
  timerVolta = setTimeout(inicio, TEMPO_TICKET_MS);
}

$('#lista-setores').addEventListener('click', (ev) => {
  const b = ev.target.closest('button[data-id]');
  if (b) escolherSetor(dados.setores.find((s) => s.id === Number(b.dataset.id)));
});
$$('#tela-tipo button[data-tipo]').forEach((b) => b.addEventListener('click', () => emitir(b.dataset.tipo)));
$('#voltar').addEventListener('click', inicio);
$('#concluir').addEventListener('click', inicio);

// Recarrega quando o admin muda setores/configurações
const socket = conectarSocket();
socket.on('config', () => { if (!emitindo) carregar(); });
socket.on('connect', () => { if (dados) carregar(); });

carregar();
document.addEventListener('contextmenu', (ev) => ev.preventDefault()); // tablet: sem menu no toque longo
