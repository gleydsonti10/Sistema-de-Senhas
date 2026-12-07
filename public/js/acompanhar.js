import { $, api, esc, toast, conectarSocket, lerForm } from './common.js';

const token = new URLSearchParams(location.search).get('t');
let whatsappDisponivel = false;

const TEXTOS = {
  AGUARDANDO: 'Aguardando chamada',
  CHAMADA: 'SUA SENHA FOI CHAMADA!',
  FINALIZADA: 'Atendimento concluído',
  AUSENTE: 'Senha chamada e não atendida',
  EXPIRADA: 'Senha expirada',
};

function render(s) {
  $('#setor').textContent = `${s.setor} · ${s.tipo === 'PREF' ? 'Preferencial' : 'Geral'}`;
  $('#codigo').textContent = s.codigo;
  const st = $('#status');
  st.className = `status ${s.status}`;
  st.textContent = TEXTOS[s.status] ?? s.status;

  let detalhe = '';
  if (s.status === 'AGUARDANDO') {
    detalhe = s.aFrente === 0 ? 'Você é o próximo do seu setor.' : `Aproximadamente ${s.aFrente} pessoa(s) na sua frente.`;
  } else if (s.status === 'CHAMADA') {
    detalhe = `Dirija-se ao ${s.guiche}.`;
    navigator.vibrate?.([400, 200, 400]);
  }
  $('#detalhe').textContent = detalhe;

  // Setor combinado: etapas concluídas, em atendimento e pendentes
  const SIT = { CONCLUIDA: 'concluída', EM_ATENDIMENTO: 'em atendimento', PENDENTE: 'aguardando' };
  $('#etapas').innerHTML = (s.etapas ?? []).map((e, i) =>
    `<li class="${e.situacao.toLowerCase()}"><b>${i + 1}.</b> ${esc(e.setor)} <span>${SIT[e.situacao]}</span></li>`).join('');
  $('#etapas').classList.toggle('oculto', !s.etapas || !['AGUARDANDO', 'CHAMADA'].includes(s.status));
  const segundaEtapa = s.etapas?.some((e) => e.situacao === 'CONCLUIDA');
  const espera = s.status === 'AGUARDANDO' && !segundaEtapa
    ? `Tempo médio de espera hoje: <b>${s.esperaMedia ?? 'ainda sendo calculado'}</b>` : '';
  $('#espera').innerHTML = espera;
  $('#espera').classList.toggle('oculto', !espera);

  const aberta = ['AGUARDANDO', 'CHAMADA'].includes(s.status);
  $('#form-whatsapp').classList.toggle('oculto', !whatsappDisponivel || s.whatsapp || !aberta);
  $('#whatsapp-ok').classList.toggle('oculto', !s.whatsapp);
}

async function carregar() {
  try {
    const r = await api(`/acompanhar/${encodeURIComponent(token)}`);
    whatsappDisponivel = r.whatsappDisponivel;
    $('#empresa').textContent = r.empresa;
    render(r.senha);
  } catch (e) {
    $('#status').textContent = e.message;
  }
}

$('#form-whatsapp').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const btn = $('button', ev.target);
  btn.disabled = true;
  try {
    const r = await api(`/acompanhar/${encodeURIComponent(token)}/whatsapp`, { metodo: 'POST', corpo: lerForm(ev.target) });
    render(r.senha);
    toast('Mensagem enviada para o seu WhatsApp!');
  } catch (e) {
    toast(e.message, true);
  } finally {
    btn.disabled = false;
  }
});

if (!token) {
  $('#status').textContent = 'Link inválido.';
} else {
  const socket = conectarSocket();
  socket.on('connect', () => { socket.emit('acompanhar', token); carregar(); });
  socket.on('senha', render);
  // Atualiza "pessoas na sua frente" quando a fila anda
  let t = null;
  socket.on('fila', () => { clearTimeout(t); t = setTimeout(carregar, 500); });
}
