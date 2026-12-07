import net from 'node:net';

/**
 * Impressão direta em impressora térmica de rede (ESC/POS, porta 9100).
 * Usado quando Admin > Configurações > Impressão = "rede".
 * No modo "navegador" quem imprime é a própria página do totem.
 */

const ESC = 0x1b;
const GS = 0x1d;

// Remove acentos: evita problemas de code page nas impressoras térmicas.
const semAcento = (t) => String(t ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '');

function qrCode(dados) {
  const d = Buffer.from(dados, 'ascii');
  const len = d.length + 3;
  return Buffer.concat([
    Buffer.from([GS, 0x28, 0x6b, 0x04, 0x00, 0x31, 0x41, 0x32, 0x00]), // modelo 2
    Buffer.from([GS, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x43, 0x06]), // tamanho do módulo
    Buffer.from([GS, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x45, 0x31]), // correção de erro M
    Buffer.from([GS, 0x28, 0x6b, len & 0xff, len >> 8, 0x31, 0x50, 0x30]), d, // armazena
    Buffer.from([GS, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x51, 0x30]), // imprime
  ]);
}

export function gerarTicketEscPos({ empresa, codigo, setor, tipo, data, mensagem, espera, url, segundaVia = false }) {
  const txt = (t) => Buffer.from(semAcento(t) + '\n', 'ascii');
  return Buffer.concat([
    Buffer.from([ESC, 0x40]), // reset
    Buffer.from([ESC, 0x61, 0x01]), // centralizado
    Buffer.from([ESC, 0x45, 0x01]), txt(empresa), Buffer.from([ESC, 0x45, 0x00]),
    txt(setor + (tipo === 'PREF' ? ' - PREFERENCIAL' : ' - GERAL')),
    txt(''),
    Buffer.from([GS, 0x21, 0x33]), txt(codigo), Buffer.from([GS, 0x21, 0x00]), // fonte 4x
    txt(''),
    txt(data),
    segundaVia ? txt('*** 2a VIA ***') : Buffer.alloc(0),
    txt(mensagem),
    txt(''),
    espera ? txt('Tempo medio de espera hoje:') : Buffer.alloc(0),
    espera ? Buffer.concat([Buffer.from([ESC, 0x45, 0x01]), txt(espera), Buffer.from([ESC, 0x45, 0x00]), txt('')]) : Buffer.alloc(0),
    url ? qrCode(url) : Buffer.alloc(0),
    url ? txt('Escaneie o QR code para acompanhar') : Buffer.alloc(0),
    url ? txt('sua senha e a fila pelo celular') : Buffer.alloc(0),
    Buffer.from([ESC, 0x64, 0x04]), // avança 4 linhas
    Buffer.from([GS, 0x56, 0x00]), // corta
  ]);
}

export function enviarParaImpressora({ host, porta = 9100 }, dados, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    if (!host) return reject(new Error('Impressora de rede não configurada'));
    const sock = net.createConnection({ host, port: porta });
    sock.setTimeout(timeoutMs);
    sock.on('connect', () => sock.end(dados));
    sock.on('timeout', () => sock.destroy(new Error('Tempo esgotado ao falar com a impressora')));
    sock.on('error', reject);
    sock.on('close', (comErro) => { if (!comErro) resolve(); });
  });
}
