import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { abrirBanco } from '../src/db.js';
import { emitirSenha, chamar, encerrar } from '../src/fila.js';
import { reimprimirSenha } from '../src/reimpressao.js';

/** Impressora de rede falsa: guarda os bytes recebidos. */
async function impressoraFalsa() {
  const recebidos = [];
  const srv = net.createServer((s) => { const partes = []; s.on('data', (d) => partes.push(d)); s.on('end', () => recebidos.push(Buffer.concat(partes).toString('latin1'))); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { porta: srv.address().port, recebidos, fechar: () => new Promise((r) => srv.close(r)) };
}

function banco(porta) {
  const db = abrirBanco(':memory:');
  const cfg = db.prepare('INSERT OR REPLACE INTO config (chave, valor) VALUES (?, ?)');
  cfg.run('impressao_modo', 'rede'); cfg.run('impressora_host', '127.0.0.1'); cfg.run('impressora_porta', String(porta));
  return db;
}

test('reimpressão envia 2ª via com código e link de acompanhamento', async () => {
  const imp = await impressoraFalsa();
  const db = banco(imp.porta);
  const s = emitirSenha(db, { setorId: 1, tipo: 'PREF' });
  const r = await reimprimirSenha(db, { senhaId: s.id, base: 'http://x' });
  await new Promise((ok) => setTimeout(ok, 50));
  await imp.fechar();
  assert.equal(r.codigo, 'LE001');
  assert.match(imp.recebidos[0], /LE001/);
  assert.match(imp.recebidos[0], /2a VIA/);
  assert.ok(imp.recebidos[0].includes(`http://x/acompanhar?t=${s.token_publico}`));
});

test('reimpressão: regras e erros', async () => {
  const imp = await impressoraFalsa();
  const db = banco(imp.porta);
  const a = emitirSenha(db, { setorId: 1, tipo: 'GERAL' });
  const b = emitirSenha(db, { setorId: 2, tipo: 'GERAL' });
  // guichê que não atende o setor da senha
  await assert.rejects(reimprimirSenha(db, { senhaId: b.id, base: 'http://x', setoresPermitidos: [1] }), /não encontrada/);
  // senha já finalizada
  chamar(db, { guicheId: 1, usuarioId: 1, senhaId: a.id });
  encerrar(db, { guicheId: 1, status: 'FINALIZADA' });
  await assert.rejects(reimprimirSenha(db, { senhaId: a.id, base: 'http://x' }), /não está mais na fila/);
  // modo sem impressora de rede
  db.prepare("UPDATE config SET valor = 'navegador' WHERE chave = 'impressao_modo'").run();
  await assert.rejects(reimprimirSenha(db, { senhaId: b.id, base: 'http://x' }), /impressora de rede/);
  await imp.fechar();
  // impressora desligada
  db.prepare("UPDATE config SET valor = 'rede' WHERE chave = 'impressao_modo'").run();
  await assert.rejects(reimprimirSenha(db, { senhaId: b.id, base: 'http://x' }), /não respondeu/);
});
