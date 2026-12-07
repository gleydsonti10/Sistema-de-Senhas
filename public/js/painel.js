import { $, api, esc, conectarSocket } from './common.js';

let ultimas = [];
let audioCtx = null;

function ativarSom() {
  audioCtx ??= new (window.AudioContext || window.webkitAudioContext)();
  audioCtx.resume();
  $('#ativar-som').classList.add('oculto');
}
$('#ativar-som').addEventListener('click', ativarSom);

// Com o Chrome em --autoplay-policy=no-user-gesture-required o som já começa liberado.
try {
  audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  if (audioCtx.state === 'running') $('#ativar-som').classList.add('oculto');
} catch { /* sem suporte a áudio */ }

function bip() {
  if (!audioCtx) return;
  const t = audioCtx.currentTime;
  [880, 660].forEach((freq, i) => {
    const o = audioCtx.createOscillator();
    const g = audioCtx.createGain();
    o.frequency.value = freq;
    g.gain.setValueAtTime(0.0001, t + i * 0.35);
    g.gain.exponentialRampToValueAtTime(0.4, t + i * 0.35 + 0.03);
    g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.35 + 0.32);
    o.connect(g).connect(audioCtx.destination);
    o.start(t + i * 0.35);
    o.stop(t + i * 0.35 + 0.35);
  });
}

// Nome falado de cada letra/dígito: evita que "E" seja lido como a palavra "e"
// e que zeros à esquerda sejam descartados.
const LETRAS = {
  A: 'á', B: 'bê', C: 'cê', D: 'dê', E: 'é', F: 'éfe', G: 'gê', H: 'agá', I: 'í', J: 'jota',
  K: 'cá', L: 'éle', M: 'ême', N: 'êne', O: 'ó', P: 'pê', Q: 'quê', R: 'érre', S: 'ésse',
  T: 'tê', U: 'ú', V: 'vê', W: 'dáblio', X: 'xis', Y: 'ípsilon', Z: 'zê',
};
const DIGITOS = ['zero', 'um', 'dois', 'três', 'quatro', 'cinco', 'seis', 'sete', 'oito', 'nove'];

/** "LE001" -> "éle, é, zero, zero, um" (cada caractere soletrado, com pausa). */
export function soletrar(codigo) {
  return [...String(codigo).toUpperCase()]
    .map((ch) => (/\d/.test(ch) ? DIGITOS[Number(ch)] : LETRAS[ch] ?? ch))
    .join(', ');
}

function falar(c) {
  if (!('speechSynthesis' in window)) return;
  const u = new SpeechSynthesisUtterance(`Senha: ${soletrar(c.codigo)}. ${c.guiche}.`);
  u.lang = 'pt-BR';
  u.rate = 0.9;
  const voz = speechSynthesis.getVoices().find((v) => v.lang?.toLowerCase().startsWith('pt'));
  if (voz) u.voice = voz;
  setTimeout(() => speechSynthesis.speak(u), 800);
}

function renderAtual(c) {
  $('#a-codigo').textContent = c?.codigo ?? '---';
  $('#a-guiche').textContent = c?.guiche ?? ' ';
  $('#a-setor').textContent = c ? (c.etapa ? `${c.setor} · ${c.etapa}` : c.setor) : ' ';
  $('#a-pref').classList.toggle('oculto', c?.tipo !== 'PREF');
}

function renderHistorico() {
  $('#historico').innerHTML = ultimas.slice(1, 7)
    .map((c) => `<li><b>${esc(c.codigo)}</b><span>${esc(c.guiche)}</span></li>`).join('');
}

function novaChamada(c) {
  ultimas = [c, ...ultimas.filter((x) => x.id !== c.id)].slice(0, 7);
  renderAtual(c);
  renderHistorico();
  const el = $('#atual');
  el.classList.remove('piscar');
  void el.offsetWidth; // reinicia a animação
  el.classList.add('piscar');
  bip();
  falar(c);
}

async function carregar() {
  try {
    const r = await api('/painel');
    $('#empresa').textContent = r.empresa;
    ultimas = r.ultimas;
    renderAtual(ultimas[0]);
    renderHistorico();
  } catch {
    setTimeout(carregar, 5000);
  }
}

setInterval(() => {
  $('#relogio').textContent = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}, 1000);

const socket = conectarSocket();
socket.on('chamada', novaChamada);
socket.on('config', carregar);
socket.on('connect', carregar);
