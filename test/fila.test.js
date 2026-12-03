import { test } from 'node:test';
import assert from 'node:assert/strict';
import { abrirBanco } from '../src/db.js';
import { decidirTipo, emitirSenha, chamar, encerrar, rechamar, proximaDoGuiche, expirarAntigas, hojeLocal } from '../src/fila.js';

function novoBanco() {
  const db = abrirBanco(':memory:');
  const vendas = db.prepare("SELECT id FROM setor WHERE sigla = 'V'").get().id;
  const caixa = db.prepare("SELECT id FROM setor WHERE sigla = 'C'").get().id;
  const admin = db.prepare("SELECT id FROM usuario WHERE login = 'admin'").get().id;
  return { db, vendas, caixa, admin };
}

/** Chama e finaliza N senhas no guichê 1, devolvendo os códigos na ordem chamada. */
function atenderSequencia(db, admin, n, guicheId = 1) {
  const codigos = [];
  let t = Date.now() + 1000;
  for (let i = 0; i < n; i++) {
    const s = chamar(db, { guicheId, usuarioId: admin, agora: t++ });
    codigos.push(s.codigo);
    encerrar(db, { guicheId, status: 'FINALIZADA', agora: t++ });
  }
  return codigos;
}

test('decidirTipo: começa pela preferencial e intercala 1:2', () => {
  assert.equal(decidirTipo([], 1, 2), 'PREF');
  assert.equal(decidirTipo(['PREF'], 1, 2), 'GERAL');
  assert.equal(decidirTipo(['GERAL', 'PREF'], 1, 2), 'GERAL');
  assert.equal(decidirTipo(['GERAL', 'GERAL', 'PREF'], 1, 2), 'PREF');
});

test('decidirTipo: proporção 2 preferenciais a cada 3 gerais', () => {
  assert.equal(decidirTipo(['PREF'], 2, 3), 'PREF');
  assert.equal(decidirTipo(['PREF', 'PREF'], 2, 3), 'GERAL');
  assert.equal(decidirTipo(['GERAL', 'GERAL', 'PREF'], 2, 3), 'GERAL');
  assert.equal(decidirTipo(['GERAL', 'GERAL', 'GERAL'], 2, 3), 'PREF');
});

test('numeração única no dia com prefixo LE, para todos os setores e tipos', () => {
  const { db, vendas, caixa } = novoBanco();
  assert.equal(emitirSenha(db, { setorId: vendas, tipo: 'GERAL' }).codigo, 'LE001');
  assert.equal(emitirSenha(db, { setorId: vendas, tipo: 'PREF' }).codigo, 'LE002');
  assert.equal(emitirSenha(db, { setorId: caixa, tipo: 'GERAL' }).codigo, 'LE003');
});

test('prefixo configurável', () => {
  const { db, vendas } = novoBanco();
  db.prepare("UPDATE config SET valor = 'AB' WHERE chave = 'prefixo_senha'").run();
  assert.equal(emitirSenha(db, { setorId: vendas, tipo: 'GERAL' }).codigo, 'AB001');
});

test('numeração reinicia no dia seguinte', () => {
  const { db, vendas } = novoBanco();
  const ontem = Date.now() - 24 * 60 * 60 * 1000;
  emitirSenha(db, { setorId: vendas, tipo: 'GERAL', agora: ontem });
  emitirSenha(db, { setorId: vendas, tipo: 'GERAL', agora: ontem + 1 });
  assert.equal(emitirSenha(db, { setorId: vendas, tipo: 'GERAL' }).codigo, 'LE001');
});

test('fila intercala 1 preferencial a cada 2 gerais', () => {
  const { db, vendas, admin } = novoBanco();
  let t = Date.now();
  for (let i = 0; i < 5; i++) emitirSenha(db, { setorId: vendas, tipo: 'GERAL', agora: t++ });
  for (let i = 0; i < 3; i++) emitirSenha(db, { setorId: vendas, tipo: 'PREF', agora: t++ });

  assert.deepEqual(atenderSequencia(db, admin, 8),
    ['LE006', 'LE001', 'LE002', 'LE007', 'LE003', 'LE004', 'LE008', 'LE005']);
});

test('quando uma fila esvazia, chama a outra', () => {
  const { db, vendas, admin } = novoBanco();
  let t = Date.now();
  for (let i = 0; i < 3; i++) emitirSenha(db, { setorId: vendas, tipo: 'PREF', agora: t++ });
  emitirSenha(db, { setorId: vendas, tipo: 'GERAL', agora: t++ });
  assert.deepEqual(atenderSequencia(db, admin, 4), ['LE001', 'LE004', 'LE002', 'LE003']);
});

test('proporção configurada por setor sobrepõe a geral', () => {
  const { db, vendas, admin } = novoBanco();
  db.prepare('UPDATE setor SET proporcao_pref = 1, proporcao_geral = 1 WHERE id = ?').run(vendas);
  let t = Date.now();
  for (let i = 0; i < 3; i++) emitirSenha(db, { setorId: vendas, tipo: 'GERAL', agora: t++ });
  for (let i = 0; i < 3; i++) emitirSenha(db, { setorId: vendas, tipo: 'PREF', agora: t++ });
  assert.deepEqual(atenderSequencia(db, admin, 6), ['LE004', 'LE001', 'LE005', 'LE002', 'LE006', 'LE003']);
});

test('guichê só pega senhas dos setores que atende', () => {
  const { db, vendas, caixa, admin } = novoBanco();
  db.prepare('DELETE FROM guiche_setor WHERE guiche_id = 1 AND setor_id = ?').run(vendas);
  emitirSenha(db, { setorId: vendas, tipo: 'PREF' });
  emitirSenha(db, { setorId: caixa, tipo: 'GERAL' });
  assert.equal(chamar(db, { guicheId: 1, usuarioId: admin }).codigo, 'LE002');
});

test('não permite chamar outra com senha em aberto; rechamar conta chamadas', () => {
  const { db, vendas, admin } = novoBanco();
  emitirSenha(db, { setorId: vendas, tipo: 'GERAL' });
  emitirSenha(db, { setorId: vendas, tipo: 'GERAL' });
  chamar(db, { guicheId: 1, usuarioId: admin });
  assert.throws(() => chamar(db, { guicheId: 1, usuarioId: admin }), /Finalize/);
  assert.equal(rechamar(db, { guicheId: 1 }).chamadas, 2);
  assert.equal(encerrar(db, { guicheId: 1, status: 'AUSENTE' }).status, 'AUSENTE');
});

test('dois guichês não recebem a mesma senha', () => {
  const { db, vendas, admin } = novoBanco();
  emitirSenha(db, { setorId: vendas, tipo: 'GERAL' });
  emitirSenha(db, { setorId: vendas, tipo: 'GERAL' });
  const a = chamar(db, { guicheId: 1, usuarioId: admin });
  const b = chamar(db, { guicheId: 2, usuarioId: admin });
  assert.notEqual(a.id, b.id);
  assert.throws(() => chamar(db, { guicheId: 3, usuarioId: admin }), /Nenhuma senha/);
});

test('setor inativo não emite senha', () => {
  const { db, vendas } = novoBanco();
  db.prepare('UPDATE setor SET ativo = 0 WHERE id = ?').run(vendas);
  assert.throws(() => emitirSenha(db, { setorId: vendas, tipo: 'GERAL' }), /inativo/);
});

test('senhas de dias anteriores expiram e saem da fila', () => {
  const { db, vendas } = novoBanco();
  emitirSenha(db, { setorId: vendas, tipo: 'GERAL', agora: Date.now() - 2 * 24 * 60 * 60 * 1000 });
  assert.equal(proximaDoGuiche(db, 1, hojeLocal()), null);
  assert.equal(expirarAntigas(db), 1);
});
