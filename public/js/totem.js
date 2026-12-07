import { $, $$, api, esc, toast, conectarSocket } from './common.js';

const TEMPO_TICKET_MS = 5000; // igual à barrinha .contagem no style.css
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
    .map((s) => `<button data-id="${s.id}"><span class="nome">${esc(s.nome)}</span><span class="seta" aria-hidden="true">→</span></button>`).join('');
  $('#lista-setores').dataset.qtd = dados.setores.length;
  $('#lista-setores').classList.toggle('muitos', dados.setores.length > 4);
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
  const espera = senha.esperaMedia ? `Tempo médio de espera hoje: ${senha.esperaMedia}` : '';
  $('#t-espera').textContent = espera;
  $('#t-espera').classList.toggle('oculto', !espera);
  mostrar('#tela-ticket');

  if (impressao.modo === 'navegador') {
    $('#p-empresa').textContent = dados.empresa;
    $('#p-setor').textContent = `${senha.setor} - ${senha.tipo === 'PREF' ? 'PREFERENCIAL' : 'GERAL'}`;
    $('#p-codigo').textContent = senha.codigo;
    $('#p-data').textContent = new Date(senha.criadaEm).toLocaleString('pt-BR');
    $('#p-msg').textContent = dados.mensagem;
    $('#p-espera').innerHTML = senha.esperaMedia ? `Tempo médio de espera hoje:<br><b>${esc(senha.esperaMedia)}</b>` : '';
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

// Reconexão automática quando instalado como aplicativo (ver /totem-sw.js).
// Só funciona em contexto seguro (HTTPS, localhost ou origem liberada no Chrome); fora disso é ignorado.
if ('serviceWorker' in navigator && window.isSecureContext) {
  navigator.serviceWorker.register('/totem-sw.js', { scope: '/totem' }).catch(() => {});
}

// Tablet: mantém a tela sempre acesa enquanto o totem estiver aberto.
// O navegador solta o bloqueio quando a página fica oculta; pedimos de novo ao voltar.
async function manterTelaAcesa() {
  try {
    if ('wakeLock' in navigator && document.visibilityState === 'visible') await navigator.wakeLock.request('screen');
  } catch { /* sem suporte ou sem permissão: segue normalmente */ }
}
manterTelaAcesa();
document.addEventListener('visibilitychange', manterTelaAcesa);

// Tela cheia garantida: se o totem abrir com a barra do navegador visível (atalho comum,
// Samsung Internet, aplicativo instalado sem tela cheia), uma camada pede um toque e o
// primeiro toque entra em tela cheia. O navegador só permite isso a partir de um toque.
const podeTelaCheia = !!document.documentElement.requestFullscreen;
function jaEmTelaCheia() {
  return !!document.fullscreenElement
    || matchMedia('(display-mode: fullscreen)').matches
    || (window.innerHeight >= screen.height - 1 && window.innerWidth >= screen.width - 1); // modo quiosque do PC
}
const camada = document.createElement('div');
camada.className = 'totem-iniciar oculto';
camada.innerHTML = '<div class="totem-logo"><img src="/img/logo.png" alt="Lerote"></div><p>Toque na tela para começar</p>';
document.body.append(camada);
function verificarTelaCheia() {
  camada.classList.toggle('oculto', !podeTelaCheia || jaEmTelaCheia());
}
camada.addEventListener('click', async (ev) => {
  ev.preventDefault();
  ev.stopPropagation();
  try {
    await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
    await manterTelaAcesa();
  } catch { /* navegador recusou: libera o totem mesmo assim */ }
  camada.classList.add('oculto');
});
document.addEventListener('fullscreenchange', () => setTimeout(verificarTelaCheia, 300));
verificarTelaCheia();
