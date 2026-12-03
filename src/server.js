import express from 'express';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server } from 'socket.io';
import { abrirBanco } from './db.js';
import { ErroNegocio } from './erros.js';
import { expirarAntigas } from './fila.js';
import { criarNotificador } from './notificador.js';
import { criarWhatsApp } from './whatsapp.js';
import { rotasPublicas } from './rotas/publicas.js';
import { rotasGuiche } from './rotas/guiche.js';
import { rotasAdmin } from './rotas/admin.js';

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORTA = Number(process.env.PORT) || 3000;

const db = abrirBanco(process.env.DB_ARQUIVO || path.join(raiz, 'data', 'senhas.db'));
const app = express();
const server = http.createServer(app);
const io = new Server(server);
const whatsapp = criarWhatsApp(process.env);
const notificar = criarNotificador({ io, db, whatsapp });
const ctx = { db, notificar, whatsapp };

app.set('trust proxy', 'loopback');
app.use(express.json({ limit: '50kb' }));

app.use('/api/guiche', rotasGuiche(ctx));
app.use('/api/admin', rotasAdmin(ctx));
app.use('/api', rotasPublicas(ctx));
app.use('/api', (req, res) => res.status(404).json({ erro: 'Rota não encontrada' }));

app.use(express.static(path.join(raiz, 'public'), { extensions: ['html'] }));
// Fonte Nunito servida localmente (funciona sem internet no totem/TV)
app.use('/fonts', express.static(path.join(raiz, 'node_modules', '@fontsource-variable', 'nunito', 'files'), { maxAge: '30d' }));

app.use((err, req, res, _next) => {
  if (err instanceof ErroNegocio) return res.status(err.status).json({ erro: err.message });
  if (err.type === 'entity.parse.failed') return res.status(400).json({ erro: 'JSON inválido' });
  if (/UNIQUE constraint failed/.test(err.message)) {
    return res.status(409).json({ erro: 'Já existe um registro com esse nome, sigla ou login.' });
  }
  console.error(err);
  res.status(500).json({ erro: 'Erro interno no servidor' });
});

io.on('connection', (socket) => {
  // Página de acompanhamento do cliente entra na "sala" da própria senha.
  socket.on('acompanhar', (token) => {
    if (typeof token === 'string' && token.length < 64) socket.join(`senha:${token}`);
  });
});

function rotinaDiaria() {
  const n = expirarAntigas(db);
  if (n) {
    console.log(`[fila] ${n} senha(s) de dias anteriores expiradas`);
    notificar.fila();
  }
}
rotinaDiaria();
setInterval(rotinaDiaria, 10 * 60 * 1000).unref();

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    console.error(`\nA porta ${PORTA} já está em uso por outro programa.`);
    console.error('Defina outra porta no arquivo .env (ex.: PORT=3002) ou feche o programa que a está usando.\n');
    process.exit(1);
  }
  throw e;
});

server.listen(PORTA, () => {
  const ips = Object.values(os.networkInterfaces()).flat()
    .filter((i) => i && i.family === 'IPv4' && !i.internal).map((i) => i.address);
  console.log(`Lerote Senhas rodando na porta ${PORTA}`);
  for (const host of ['localhost', ...ips]) console.log(`  http://${host}:${PORTA}`);
  console.log(`WhatsApp: ${whatsapp.ativo ? 'ativo' : 'desativado (configure .env)'}`);
});

function desligar() {
  server.close();
  db.close();
  process.exit(0);
}
process.on('SIGINT', desligar);
process.on('SIGTERM', desligar);
