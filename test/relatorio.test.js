import { test } from 'node:test';
import assert from 'node:assert/strict';
import { abrirBanco } from '../src/db.js';
import { emitirSenha, chamar, encerrar, hojeLocal } from '../src/fila.js';
import { gerarRelatorio, listarSenhas, lerFiltros } from '../src/relatorio.js';

function cenario() {
  const db = abrirBanco(':memory:');
  const vendas = db.prepare("SELECT id FROM setor WHERE sigla = 'V'").get().id;
  const caixa = db.prepare("SELECT id FROM setor WHERE sigla = 'C'").get().id;
  const admin = db.prepare("SELECT id FROM usuario WHERE login = 'admin'").get().id;
  const t0 = Date.now();
  // 3 senhas de Vendas (1 preferencial) e 1 de Caixa.
  emitirSenha(db, { setorId: vendas, tipo: 'PREF', agora: t0 });
  emitirSenha(db, { setorId: vendas, tipo: 'GERAL', agora: t0 + 1 });
  emitirSenha(db, { setorId: vendas, tipo: 'GERAL', agora: t0 + 2 });
  emitirSenha(db, { setorId: caixa, tipo: 'GERAL', agora: t0 + 3 });
  // Guichê 1: atende uma (espera 60s, atendimento 120s) e marca outra como ausente.
  chamar(db, { guicheId: 1, usuarioId: admin, agora: t0 + 60_000 });
  encerrar(db, { guicheId: 1, status: 'FINALIZADA', agora: t0 + 180_000 });
  chamar(db, { guicheId: 1, usuarioId: admin, agora: t0 + 200_000 });
  encerrar(db, { guicheId: 1, status: 'AUSENTE', agora: t0 + 210_000 });
  return { db, vendas, caixa, admin };
}

test('relatório: resumo conta emitidas, atendidas, ausentes e em aberto', () => {
  const { db } = cenario();
  const r = gerarRelatorio(db, {});
  assert.equal(r.resumo.emitidas, 4);
  assert.equal(r.resumo.preferenciais, 1);
  assert.equal(r.resumo.atendidas, 1);
  assert.equal(r.resumo.ausentes, 1);
  assert.equal(r.resumo.em_aberto, 2);
  assert.equal(r.resumo.atendimento_medio_ms, 120_000);
  assert.equal(r.porDia.length, 1);
  assert.equal(r.porDia[0].emitidas, 4);
  assert.equal(r.porGuiche.length, 1);
  assert.equal(r.porGuiche[0].atendidas, 1);
  assert.equal(r.porGuiche[0].ausentes, 1);
  assert.equal(r.porAtendente[0].atendidas, 1);
});

test('relatório: filtros por setor e tipo', () => {
  const { db, vendas, caixa } = cenario();
  assert.equal(gerarRelatorio(db, { setor: String(caixa) }).resumo.emitidas, 1);
  assert.equal(gerarRelatorio(db, { setor: String(vendas), tipo: 'GERAL' }).resumo.emitidas, 2);
  assert.equal(gerarRelatorio(db, { tipo: 'PREF' }).resumo.emitidas, 1);
});

test('relatório: período sem movimento traz dias zerados', () => {
  const { db } = cenario();
  const r = gerarRelatorio(db, { de: '2020-01-01', ate: '2020-01-03' });
  assert.equal(r.resumo.emitidas, 0);
  assert.deepEqual(r.porDia.map((d) => [d.data, d.emitidas]), [['2020-01-01', 0], ['2020-01-02', 0], ['2020-01-03', 0]]);
});

test('relatório: valida datas e filtros', () => {
  assert.throws(() => lerFiltros({ de: '2026-02-10', ate: '2026-02-01' }), /data final/);
  assert.throws(() => lerFiltros({ de: '2024-01-01', ate: '2026-01-01' }), /366 dias/);
  assert.throws(() => lerFiltros({ tipo: 'XYZ' }), /Tipo inválido/);
  assert.throws(() => lerFiltros({ setor: 'abc' }), /Setor/);
  assert.equal(lerFiltros({}).filtros.de, hojeLocal());
});

test('lista de senhas: status, busca, paginação e exportação', () => {
  const { db } = cenario();
  assert.equal(listarSenhas(db, {}).total, 4);
  assert.equal(listarSenhas(db, { status: 'AUSENTE' }).total, 1);
  assert.equal(listarSenhas(db, { busca: '003' }).senhas[0].codigo, 'LE003');
  assert.equal(listarSenhas(db, { busca: '%' }).total, 0); // curinga do LIKE é tratado como texto
  const p = listarSenhas(db, { por_pagina: '10', pagina: '1' });
  assert.equal(p.paginas, 1);
  const finalizada = listarSenhas(db, { status: 'FINALIZADA' }).senhas[0];
  assert.equal(finalizada.espera_ms, 60_000);
  assert.equal(finalizada.atendimento_ms, 120_000);
  assert.equal(finalizada.guiche, 'Guichê 1');
  assert.equal(listarSenhas(db, { todas: '1' }).senhas.length, 4);
  assert.throws(() => listarSenhas(db, { status: 'X' }), /Status inválido/);
});
