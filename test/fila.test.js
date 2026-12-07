import { test } from 'node:test';
import assert from 'node:assert/strict';
import { abrirBanco } from '../src/db.js';
import { decidirTipo, emitirSenha, chamar, encerrar, rechamar, proximaDoGuiche, expirarAntigas, hojeLocal, esperaMediaDoDia, textoEspera, visaoPublica, filaDoGuiche } from '../src/fila.js';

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

test('tempo médio de espera do dia por setor', () => {
  const { db, vendas, caixa, admin } = novoBanco();
  const t0 = new Date(); t0.setHours(9, 0, 0, 0);
  const base = t0.getTime();
  const min = 60000;
  emitirSenha(db, { setorId: vendas, tipo: 'GERAL', agora: base });
  emitirSenha(db, { setorId: vendas, tipo: 'GERAL', agora: base + min });
  const terceira = emitirSenha(db, { setorId: vendas, tipo: 'GERAL', agora: base + 2 * min });
  assert.equal(esperaMediaDoDia(db, vendas, hojeLocal(t0)), null); // ninguém chamado ainda
  assert.equal(visaoPublica(db, terceira).esperaMedia, null);

  chamar(db, { guicheId: 1, usuarioId: admin, agora: base + 10 * min }); // esperou 10 min
  encerrar(db, { guicheId: 1, status: 'FINALIZADA', agora: base + 12 * min });
  chamar(db, { guicheId: 1, usuarioId: admin, agora: base + 21 * min }); // esperou 20 min
  assert.equal(esperaMediaDoDia(db, vendas, hojeLocal(t0)), 15 * min);
  assert.equal(esperaMediaDoDia(db, caixa, hojeLocal(t0)), null); // outro setor não conta
  assert.equal(visaoPublica(db, terceira).esperaMedia, 'cerca de 15 min');
});

test('textoEspera', () => {
  assert.equal(textoEspera(null), null);
  assert.equal(textoEspera(20000), 'menos de 1 min');
  assert.equal(textoEspera(7.4 * 60000), 'cerca de 7 min');
  assert.equal(textoEspera(65 * 60000), 'cerca de 1h 05min');
});

test('intercalação vale para a fila inteira do guichê, mesmo com setores diferentes', () => {
  const { db, vendas, caixa, admin } = novoBanco();
  let t = Date.now();
  // gerais só de Vendas, preferenciais só de Caixa (caso real que ficava 7 gerais seguidas)
  for (let i = 0; i < 6; i++) emitirSenha(db, { setorId: vendas, tipo: 'GERAL', agora: t++ });
  for (let i = 0; i < 2; i++) emitirSenha(db, { setorId: caixa, tipo: 'PREF', agora: t++ });
  emitirSenha(db, { setorId: vendas, tipo: 'PREF', agora: t++ }); // preferencial que chegou por último

  const fila = filaDoGuiche(db, 1);
  const esperado = ['LE007', 'LE001', 'LE002', 'LE008', 'LE003', 'LE004', 'LE009', 'LE005', 'LE006'];
  assert.deepEqual(fila.aguardando.map((s) => s.codigo), esperado); // lista já na ordem de chamada
  assert.equal(fila.proximaId, fila.aguardando[0].id);
  assert.deepEqual(atenderSequencia(db, admin, 9), esperado);
});

test('atendente só chama os setores do seu cadastro', () => {
  const { db, vendas, caixa, admin } = novoBanco();
  const ana = Number(db.prepare("INSERT INTO usuario (nome, login, senha_hash, perfil) VALUES ('Ana', 'ana', 'x', 'ATENDENTE')").run().lastInsertRowid);
  let t = Date.now();
  const v1 = emitirSenha(db, { setorId: vendas, tipo: 'GERAL', agora: t++ });
  const c1 = emitirSenha(db, { setorId: caixa, tipo: 'GERAL', agora: t++ });
  emitirSenha(db, { setorId: caixa, tipo: 'PREF', agora: t++ });

  // sem setores marcados: vê todos os setores do guichê
  assert.equal(filaDoGuiche(db, 1, undefined, ana).aguardando.length, 3);

  db.prepare('INSERT INTO usuario_setor (usuario_id, setor_id) VALUES (?, ?)').run(ana, caixa);
  const fila = filaDoGuiche(db, 1, undefined, ana);
  assert.deepEqual(fila.setores.map((s) => s.id), [caixa]);
  assert.deepEqual(fila.aguardando.map((s) => s.codigo), ['LE003', 'LE002']); // só Caixa (preferencial primeiro)
  // não pode chamar pela lista senha de outro setor
  assert.throws(() => chamar(db, { guicheId: 1, usuarioId: ana, senhaId: v1.id }), /não está disponível/);
  // "chamar próxima" pula Vendas, mesmo sendo a mais antiga
  assert.equal(chamar(db, { guicheId: 1, usuarioId: ana }).codigo, 'LE003');
  encerrar(db, { guicheId: 1, status: 'FINALIZADA' });
  assert.equal(chamar(db, { guicheId: 1, usuarioId: ana }).id, c1.id);
  encerrar(db, { guicheId: 1, status: 'FINALIZADA' });
  assert.throws(() => chamar(db, { guicheId: 1, usuarioId: ana }), /Nenhuma senha/);
  // outro usuário (sem setores marcados) continua chamando Vendas
  assert.equal(chamar(db, { guicheId: 2, usuarioId: admin }).id, v1.id);
});

test('banco com a coluna antiga tipo_senha: coluna é removida', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const os = await import('node:os');
  const path = await import('node:path');
  const fs = await import('node:fs');
  const arq = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'senhas-')), 'antigo.db');
  const velho = new DatabaseSync(arq);
  velho.exec(`CREATE TABLE usuario (id INTEGER PRIMARY KEY AUTOINCREMENT, nome TEXT NOT NULL, login TEXT NOT NULL UNIQUE,
    senha_hash TEXT NOT NULL, perfil TEXT NOT NULL, ativo INTEGER NOT NULL DEFAULT 1,
    tipo_senha TEXT NOT NULL DEFAULT 'AMBOS' CHECK (tipo_senha IN ('AMBOS', 'GERAL', 'PREF')));
    INSERT INTO usuario (nome, login, senha_hash, perfil) VALUES ('Ana', 'ana', 'x', 'ATENDENTE');`);
  velho.close();
  const db = abrirBanco(arq);
  const cols = db.prepare('PRAGMA table_info(usuario)').all().map((c) => c.name);
  assert.ok(!cols.includes('tipo_senha'));
  assert.equal(db.prepare("SELECT nome FROM usuario WHERE login = 'ana'").get().nome, 'Ana');
  db.close();
});
