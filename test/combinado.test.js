import { test } from 'node:test';
import assert from 'node:assert/strict';
import { abrirBanco } from '../src/db.js';
import { emitirSenha, chamar, encerrar, filaDoGuiche, visaoPublica, obterSenha } from '../src/fila.js';
import { gerarRelatorio, listarSenhas } from '../src/relatorio.js';

/** Vendas, Caixa e o combinado "Vendas / Caixa". Guichê 1 só Vendas, guichê 2 só Caixa. */
function cenario() {
  const db = abrirBanco(':memory:');
  const vendas = db.prepare("SELECT id FROM setor WHERE sigla = 'V'").get().id;
  const caixa = db.prepare("SELECT id FROM setor WHERE sigla = 'C'").get().id;
  const combo = Number(db.prepare("INSERT INTO setor (nome, sigla, ordem) VALUES ('Vendas / Caixa', 'VC', 3)").run().lastInsertRowid);
  db.prepare('INSERT INTO setor_etapa (setor_id, etapa_id) VALUES (?, ?), (?, ?)').run(combo, vendas, combo, caixa);
  db.prepare('DELETE FROM guiche_setor WHERE guiche_id IN (1, 2)').run();
  db.prepare('INSERT INTO guiche_setor (guiche_id, setor_id) VALUES (1, ?), (2, ?)').run(vendas, caixa);
  const admin = db.prepare("SELECT id FROM usuario WHERE login = 'admin'").get().id;
  return { db, vendas, caixa, combo, admin };
}
const codigos = (db, guiche) => filaDoGuiche(db, guiche).aguardando.map((s) => s.codigo);

test('senha combinada: aparece nas duas filas e, ao finalizar a 1ª etapa, volta para a outra pela hora de chegada', () => {
  const { db, combo, caixa, admin } = cenario();
  let t = Date.now();
  const c = emitirSenha(db, { setorId: combo, tipo: 'GERAL', agora: t++ });  // LE001
  emitirSenha(db, { setorId: caixa, tipo: 'GERAL', agora: t++ });            // LE002
  emitirSenha(db, { setorId: caixa, tipo: 'PREF', agora: t++ });             // LE003
  assert.ok(codigos(db, 1).includes('LE001'));
  assert.ok(codigos(db, 2).includes('LE001'));

  // Guichê 1 (Vendas) chama: sai das duas filas
  assert.equal(chamar(db, { guicheId: 1, usuarioId: admin, agora: t += 1000 }).codigo, 'LE001');
  assert.equal(obterSenha(db, c.id).etapa_nome, 'Vendas');
  assert.ok(!codigos(db, 2).includes('LE001'));
  assert.equal(visaoPublica(db, obterSenha(db, c.id)).etapas.map((e) => e.situacao).join(), 'EM_ATENDIMENTO,PENDENTE');

  // Finaliza em Vendas: volta para Caixa pela hora de chegada (chegou antes da LE002; a preferencial
  // LE003 sai primeiro pela intercalação 1P:2G)
  const r = encerrar(db, { guicheId: 1, status: 'FINALIZADA', agora: t += 60000 });
  assert.equal(r.status, 'AGUARDANDO');
  assert.equal(r.proximaEtapa, 'Caixa');
  assert.deepEqual(codigos(db, 2), ['LE003', 'LE001', 'LE002']);
  assert.deepEqual(codigos(db, 1), []); // não volta para Vendas
  const pub = visaoPublica(db, obterSenha(db, c.id));
  assert.equal(pub.aFrente, 0); // ninguém que espera por Caixa chegou antes dele
  assert.equal(pub.etapas.map((e) => e.situacao).join(), 'CONCLUIDA,PENDENTE');

  // Caixa chama a LE001 e finaliza: acabou
  assert.equal(chamar(db, { guicheId: 2, usuarioId: admin, senhaId: c.id, agora: t += 30000 }).etapa_nome, 'Caixa');
  const fim = encerrar(db, { guicheId: 2, status: 'FINALIZADA', agora: t += 90000 });
  assert.equal(fim.status, 'FINALIZADA');
  assert.equal(fim.proximaEtapa, undefined);

  // Relatório: 1 senha emitida (no combinado), 2 atendimentos (um em cada setor)
  const rel = gerarRelatorio(db, {});
  assert.equal(rel.resumo.emitidas, 3);
  assert.equal(rel.resumo.atendidas, 2);
  assert.equal(rel.resumo.senhas_concluidas, 1);
  const linha = (nome) => rel.porSetor.find((l) => l.setor === nome && l.tipo === 'GERAL');
  assert.equal(linha('Vendas / Caixa').total, 1);
  assert.equal(linha('Vendas').atendidas, 1);
  assert.equal(linha('Caixa').atendidas, 1);
  assert.equal(linha('Caixa').espera_media_ms, 30000); // espera da 2ª etapa conta do retorno
  const lista = listarSenhas(db, { busca: 'LE001' }).senhas[0];
  assert.equal(lista.etapas, 'Vendas → Caixa');
  assert.equal(lista.guiche, 'Guichê 1 → Guichê 2');
  assert.equal(lista.atendimento_ms, 150000);
  // filtro por Caixa inclui a senha combinada
  assert.equal(gerarRelatorio(db, { setor: String(caixa) }).resumo.emitidas, 3);
});

test('senha combinada: ordem não importa e "não compareceu" encerra tudo', () => {
  const { db, combo, admin } = cenario();
  const a = emitirSenha(db, { setorId: combo, tipo: 'GERAL' });
  const b = emitirSenha(db, { setorId: combo, tipo: 'PREF' });
  // começa pelo Caixa (guichê 2)
  chamar(db, { guicheId: 2, usuarioId: admin, senhaId: a.id });
  assert.equal(encerrar(db, { guicheId: 2, status: 'FINALIZADA' }).proximaEtapa, 'Vendas');
  assert.ok(codigos(db, 1).includes(a.codigo));
  // a outra senha: ausente na 1ª etapa encerra
  chamar(db, { guicheId: 2, usuarioId: admin, senhaId: b.id });
  assert.equal(encerrar(db, { guicheId: 2, status: 'AUSENTE' }).status, 'AUSENTE');
  assert.ok(!codigos(db, 1).includes(b.codigo));
});

test('retorno respeita quem chegou antes na outra fila (20 pais em Caixa)', () => {
  const { db, combo, caixa, admin } = cenario();
  let t = Date.now();
  for (let i = 0; i < 20; i++) emitirSenha(db, { setorId: caixa, tipo: 'GERAL', agora: t++ }); // LE001..LE020
  const pai = emitirSenha(db, { setorId: combo, tipo: 'GERAL', agora: t++ });                   // LE021
  const depois = emitirSenha(db, { setorId: caixa, tipo: 'GERAL', agora: t++ });                 // LE022
  chamar(db, { guicheId: 1, usuarioId: admin, agora: t += 1000 });          // Vendas atende o pai
  encerrar(db, { guicheId: 1, status: 'FINALIZADA', agora: t += 1000 });    // rápido
  const fila = codigos(db, 2);
  assert.equal(fila.indexOf(pai.codigo), 20);                 // depois dos 20 que chegaram antes
  assert.equal(fila.indexOf(depois.codigo), 21);              // na frente de quem chegou depois
  assert.equal(visaoPublica(db, obterSenha(db, pai.id)).aFrente, 20);
  // Se a fila de Caixa já passou da hora dele, volta como próximo
  for (let i = 0; i < 20; i++) {
    chamar(db, { guicheId: 2, usuarioId: admin, agora: t += 1000 });
    encerrar(db, { guicheId: 2, status: 'FINALIZADA', agora: t += 1000 });
  }
  assert.equal(codigos(db, 2)[0], pai.codigo);
});

test('guichê que atende as duas etapas atende uma de cada vez', () => {
  const { db, combo, vendas, caixa, admin } = cenario();
  db.prepare('DELETE FROM guiche_setor WHERE guiche_id = 3 AND setor_id NOT IN (?, ?)').run(vendas, caixa);
  const a = emitirSenha(db, { setorId: combo, tipo: 'GERAL' });
  assert.equal(chamar(db, { guicheId: 3, usuarioId: admin }).etapa_nome, 'Vendas');
  encerrar(db, { guicheId: 3, status: 'FINALIZADA' });
  assert.equal(chamar(db, { guicheId: 3, usuarioId: admin }).id, a.id);
  assert.equal(obterSenha(db, a.id).etapa_nome, 'Caixa');
});

test('migração: senhas chamadas antes viram atendimentos', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const os = await import('node:os');
  const path = await import('node:path');
  const fs = await import('node:fs');
  const arq = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'senhas-')), 'antigo.db');
  const db0 = abrirBanco(arq);
  db0.exec('DROP TABLE atendimento');
  const s = emitirSenha(db0, { setorId: 1, tipo: 'GERAL', agora: 1000 });
  db0.prepare("UPDATE senha SET status = 'FINALIZADA', chamada_em = 61000, ultima_chamada_em = 61000, chamadas = 1, guiche_id = 1, usuario_id = 1, finalizada_em = 121000 WHERE id = ?").run(s.id);
  db0.close();
  const db = abrirBanco(arq);
  const a = db.prepare('SELECT * FROM atendimento').all();
  assert.equal(a.length, 1);
  assert.equal(a[0].status, 'FINALIZADA');
  assert.equal(a[0].chamada_em - a[0].espera_desde, 60000);
  db.close();
});
