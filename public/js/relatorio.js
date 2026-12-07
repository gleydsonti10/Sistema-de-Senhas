// Aba "Relatório" do Admin: filtros, resumo, gráficos, tabelas, lista de senhas,
// exportação para Excel (CSV) e impressão.
import { $, $$, esc, toast, fmtDuracao, fmtHora, tipoTag, lerForm } from './common.js';

const STATUS_NOME = {
  FINALIZADA: 'Atendida', AUSENTE: 'Ausente', AGUARDANDO: 'Aguardando', CHAMADA: 'Chamada', EXPIRADA: 'Expirada',
};
const DIAS_SEMANA = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];

let req;            // função de chamada autenticada à API (vem do admin.js)
let dados = null;   // último relatório carregado
let paginaAtual = 1;

// ---------- Utilidades ----------
const isoLocal = (d) => d.toLocaleDateString('sv-SE');
const hojeISO = () => isoLocal(new Date());
const fmtData = (iso) => (iso ? iso.split('-').reverse().join('/') : '—');
const fmtDataCurta = (iso) => iso.slice(8, 10) + '/' + iso.slice(5, 7);
const diaSemana = (iso) => DIAS_SEMANA[new Date(`${iso}T12:00:00`).getDay()];
const fmtNum = (n) => Number(n ?? 0).toLocaleString('pt-BR');
const pct = (parte, total) => (total ? `${Math.round((parte / total) * 100)}%` : '—');
const statusTag = (s) => `<span class="tag status ${s}">${STATUS_NOME[s] ?? s}</span>`;
const vazio = (cols, msg = 'Sem dados no período.') => `<tr><td colspan="${cols}" class="muted">${msg}</td></tr>`;

/** Duração em h:mm:ss, formato que o Excel reconhece como tempo. */
function duracaoPlanilha(ms) {
  if (ms == null) return '';
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}
/** dd/mm/aaaa hh:mm (sem vírgula, para o Excel reconhecer como data e hora). */
const dataHoraPlanilha = (ms) => (ms ? `${fmtData(isoLocal(new Date(ms)))} ${fmtHora(ms)}` : '');

/** Filtros do formulário principal, sem os campos vazios. */
function filtrosAtuais() {
  return Object.fromEntries(Object.entries(lerForm($('#form-relatorio'))).filter(([, v]) => v !== ''));
}
const qs = (o) => new URLSearchParams(o).toString();

/** Texto legível dos filtros, para a impressão e as planilhas. */
function descricaoFiltros() {
  const f = $('#form-relatorio').elements;
  const partes = [`Período: ${fmtData(f.de.value)} a ${fmtData(f.ate.value)}`];
  for (const [nome, rotulo] of [['setor', 'Setor'], ['guiche', 'Guichê'], ['atendente', 'Atendente'], ['tipo', 'Tipo']]) {
    const sel = f[nome];
    if (sel.value) partes.push(`${rotulo}: ${sel.options[sel.selectedIndex].text}`);
  }
  return partes.join(' · ');
}

// ---------- Atalhos de período ----------
function aplicarPeriodo(tipo) {
  const hoje = new Date();
  let de = new Date(hoje);
  let ate = new Date(hoje);
  if (tipo === 'ontem') { de.setDate(de.getDate() - 1); ate = new Date(de); }
  if (tipo === '7d') de.setDate(de.getDate() - 6);
  if (tipo === '30d') de.setDate(de.getDate() - 29);
  if (tipo === 'mes') de = new Date(hoje.getFullYear(), hoje.getMonth(), 1);
  if (tipo === 'mes-ant') {
    de = new Date(hoje.getFullYear(), hoje.getMonth() - 1, 1);
    ate = new Date(hoje.getFullYear(), hoje.getMonth(), 0);
  }
  const f = $('#form-relatorio').elements;
  f.de.value = isoLocal(de);
  f.ate.value = isoLocal(ate);
  $$('[data-periodo]').forEach((b) => b.classList.toggle('ativo', b.dataset.periodo === tipo));
}

// ---------- Gráfico de barras (SVG) ----------
const graficos = new Map(); // elemento -> itens, para redesenhar ao mudar o tamanho

/** Escala "redonda" para o eixo Y: devolve [máximo, passo]. */
function escala(max) {
  if (max <= 0) return [1, 1];
  const bruto = max / 4;
  const pot = 10 ** Math.floor(Math.log10(bruto));
  const passo = [1, 2, 5, 10].map((m) => m * pot).find((p) => p >= bruto);
  const passoInt = Math.max(1, Math.round(passo));
  return [Math.ceil(max / passoInt) * passoInt, passoInt];
}

/** Barra com os cantos de cima arredondados, apoiada na base. */
function caminhoBarra(x, y, w, h) {
  const r = Math.min(4, w / 2, h);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

/**
 * itens: [{ rotulo, valor, titulo, linhas: [[nome, valor], ...] }]
 * Uma série só (senhas emitidas), na cor da marca; o título do cartão nomeia a série.
 */
function desenharBarras(el, itens) {
  graficos.set(el, itens);
  if (!itens.length || itens.every((i) => !i.valor)) {
    el.innerHTML = '<div class="vazio">Sem senhas no período.</div>';
    return;
  }
  const W = Math.max(280, el.clientWidth || 600);
  const H = 240;
  const m = { t: 20, r: 6, b: 24, l: 38 };
  const pw = W - m.l - m.r;
  const ph = H - m.t - m.b;
  const [maxY, passo] = escala(Math.max(...itens.map((i) => i.valor)));
  const y = (v) => m.t + ph - (v / maxY) * ph;
  const banda = pw / itens.length;
  const larg = Math.max(2, Math.min(44, banda - Math.max(2, banda * 0.28)));
  const cadaRotulo = Math.max(1, Math.ceil(itens.length / Math.floor(pw / 42)));
  const iMax = itens.reduce((a, it, i) => (it.valor > itens[a].valor ? i : a), 0);

  let svg = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Gráfico de barras">`;
  for (let v = 0; v <= maxY; v += passo) {
    svg += `<line class="${v ? 'graf-grade' : 'graf-base'}" x1="${m.l}" x2="${W - m.r}" y1="${y(v)}" y2="${y(v)}"/>`;
    svg += `<text class="graf-eixo" x="${m.l - 8}" y="${y(v) + 4}" text-anchor="end">${fmtNum(v)}</text>`;
  }
  itens.forEach((it, i) => {
    const x0 = m.l + i * banda;
    const xb = x0 + (banda - larg) / 2;
    const h = (it.valor / maxY) * ph;
    svg += `<g class="graf-col" data-i="${i}" tabindex="0" aria-label="${esc(it.titulo)}: ${it.valor}">`;
    svg += `<rect class="graf-alvo" x="${x0}" y="${m.t}" width="${banda}" height="${ph}"/>`;
    if (it.valor) svg += `<path class="graf-barra" d="${caminhoBarra(xb, y(it.valor), larg, h)}"/>`;
    svg += '</g>';
    if (i === iMax && it.valor) {
      svg += `<text class="graf-rotulo" x="${xb + larg / 2}" y="${y(it.valor) - 6}" text-anchor="middle">${fmtNum(it.valor)}</text>`;
    }
    if (i % cadaRotulo === 0) {
      svg += `<text class="graf-eixo" x="${x0 + banda / 2}" y="${H - 6}" text-anchor="middle">${esc(it.rotulo)}</text>`;
    }
  });
  el.innerHTML = svg + '</svg>';
}

function mostrarDica(col) {
  const el = col.closest('.grafico-area');
  const it = graficos.get(el)?.[Number(col.dataset.i)];
  if (!it) return;
  const dica = $('#grafico-dica');
  dica.innerHTML = `<b>${esc(it.titulo)}</b>${it.linhas.map(([k, v]) => `<span>${esc(k)} <b>${esc(v)}</b></span>`).join('')}`;
  dica.classList.remove('oculto');
  const r = col.getBoundingClientRect();
  const d = dica.getBoundingClientRect();
  const x = Math.min(window.innerWidth - d.width - 8, Math.max(8, r.left + r.width / 2 - d.width / 2));
  const yTopo = r.top - d.height - 8;
  dica.style.left = `${x}px`;
  dica.style.top = `${yTopo < 8 ? r.bottom + 8 : yTopo}px`;
  $$('.graf-col.foco').forEach((c) => c.classList.remove('foco'));
  col.classList.add('foco');
}
function esconderDica() {
  $('#grafico-dica').classList.add('oculto');
  $$('.graf-col.foco').forEach((c) => c.classList.remove('foco'));
}

function ligarGraficos() {
  for (const area of $$('.grafico-area')) {
    area.addEventListener('mouseover', (ev) => { const c = ev.target.closest('.graf-col'); if (c) mostrarDica(c); });
    area.addEventListener('mouseleave', esconderDica);
    area.addEventListener('focusin', (ev) => { const c = ev.target.closest('.graf-col'); if (c) mostrarDica(c); });
    area.addEventListener('focusout', esconderDica);
  }
  window.addEventListener('scroll', esconderDica, { passive: true });
  // Redesenha um gráfico quando a largura da área dele muda (janela, cartão vizinho que aparece/some).
  const larguras = new WeakMap();
  const timers = new WeakMap();
  const obs = new ResizeObserver((entradas) => {
    for (const e of entradas) {
      const el = e.target;
      const w = Math.round(e.contentRect.width);
      if (!w || larguras.get(el) === w) continue;
      larguras.set(el, w);
      clearTimeout(timers.get(el));
      timers.set(el, setTimeout(() => { if (graficos.has(el)) desenharBarras(el, graficos.get(el)); }, 100));
    }
  });
  $$('.grafico-area').forEach((el) => obs.observe(el));
}

// ---------- Renderização ----------
function renderResumo(r) {
  const s = r.resumo;
  const chamadas = s.atendidas + s.ausentes;
  const cartoes = [
    ['Emitidas', fmtNum(s.emitidas), `${fmtNum(s.preferenciais)} preferenciais (${pct(s.preferenciais, s.emitidas)})`],
    ['Atendimentos', fmtNum(s.atendidas), `${fmtNum(s.senhas_concluidas)} senhas concluídas (${pct(s.senhas_concluidas, s.emitidas)})`],
    ['Ausentes', fmtNum(s.ausentes), `${pct(s.ausentes, chamadas)} das chamadas`],
    ['Espera média', fmtDuracao(s.espera_media_ms), `Maior espera: ${fmtDuracao(s.espera_max_ms)}`],
    ['Atendimento médio', fmtDuracao(s.atendimento_medio_ms), 'Da chamada até finalizar'],
    ['Não atendidas', fmtNum(s.em_aberto + s.expiradas), `${fmtNum(s.em_aberto)} em aberto · ${fmtNum(s.expiradas)} expiradas`],
  ];
  $('#rel-resumo').innerHTML = cartoes.map(([rotulo, valor, detalhe]) => `
    <div class="rel-numero"><div class="rotulo">${rotulo}</div><div class="valor">${valor}</div><div class="detalhe">${detalhe}</div></div>`).join('');
}

function renderGraficos(r) {
  // Mostra/esconde o cartão "por dia" ANTES de desenhar, para o gráfico por hora já medir a largura final.
  const variosDias = r.porDia.length > 1;
  $('#cartao-graf-dia').classList.toggle('oculto', !variosDias);

  // Por hora: preenche as horas vazias entre a primeira e a última com zero.
  const mapaHora = new Map(r.porHora.map((l) => [l.hora, l]));
  const horas = r.porHora.length ? r.porHora.map((l) => l.hora) : [];
  const itensHora = [];
  if (horas.length) {
    for (let h = Math.min(...horas); h <= Math.max(...horas); h++) {
      const l = mapaHora.get(h) ?? { emitidas: 0, espera_media_ms: null };
      const hh = String(h).padStart(2, '0');
      itensHora.push({
        rotulo: `${hh}h`, valor: l.emitidas, titulo: `${hh}h às ${String(h + 1).padStart(2, '0')}h`,
        linhas: [['Emitidas', fmtNum(l.emitidas)], ['Espera média', fmtDuracao(l.espera_media_ms)]],
      });
    }
  }
  desenharBarras($('#graf-hora'), itensHora);

  if (variosDias) {
    desenharBarras($('#graf-dia'), r.porDia.map((l) => ({
      rotulo: fmtDataCurta(l.data), valor: l.emitidas, titulo: `${diaSemana(l.data)}, ${fmtData(l.data)}`,
      linhas: [['Emitidas', fmtNum(l.emitidas)], ['Atendimentos', fmtNum(l.atendidas)], ['Ausentes', fmtNum(l.ausentes)],
        ['Espera média', fmtDuracao(l.espera_media_ms)]],
    })));
  } else {
    graficos.delete($('#graf-dia'));
  }
}

function renderTabelas(r) {
  const s = r.resumo;
  $('#tab-rel-setor').innerHTML = `
    <tr><th>Setor</th><th>Tipo</th><th class="num">Emitidas</th><th class="num">Atendimentos</th><th class="num">Ausentes</th>
        <th class="num">Em aberto</th><th class="num">Expiradas</th><th class="num">Espera média</th><th class="num">Espera máx.</th><th class="num">Atendimento médio</th></tr>
    ${r.porSetor.map((l) => `<tr><td>${esc(l.setor)}</td><td>${tipoTag(l.tipo)}</td>
      <td class="num">${fmtNum(l.total)}</td><td class="num">${fmtNum(l.atendidas)}</td><td class="num">${fmtNum(l.ausentes)}</td>
      <td class="num">${fmtNum(l.em_aberto)}</td><td class="num">${fmtNum(l.expiradas)}</td><td class="num">${fmtDuracao(l.espera_media_ms)}</td>
      <td class="num">${fmtDuracao(l.espera_max_ms)}</td><td class="num">${fmtDuracao(l.atendimento_medio_ms)}</td></tr>`).join('') || vazio(10)}
    ${r.porSetor.length > 1 ? `<tr class="total"><td colspan="2">Total</td>
      <td class="num">${fmtNum(s.emitidas)}</td><td class="num">${fmtNum(s.atendidas)}</td><td class="num">${fmtNum(s.ausentes)}</td>
      <td class="num">${fmtNum(s.em_aberto)}</td><td class="num">${fmtNum(s.expiradas)}</td><td class="num">${fmtDuracao(s.espera_media_ms)}</td>
      <td class="num">${fmtDuracao(s.espera_max_ms)}</td><td class="num">${fmtDuracao(s.atendimento_medio_ms)}</td></tr>` : ''}`;

  $('#tab-rel-atendente').innerHTML = `
    <tr><th>Atendente</th><th class="num">Atendimentos</th><th class="num">Ausentes</th><th class="num">Tempo médio</th></tr>
    ${r.porAtendente.map((l) => `<tr><td>${esc(l.atendente)}</td><td class="num">${fmtNum(l.atendidas)}</td>
      <td class="num">${fmtNum(l.ausentes)}</td><td class="num">${fmtDuracao(l.atendimento_medio_ms)}</td></tr>`).join('') || vazio(4, 'Sem dados.')}`;

  $('#tab-rel-guiche').innerHTML = `
    <tr><th>Guichê</th><th class="num">Atendimentos</th><th class="num">Ausentes</th><th class="num">Espera média</th><th class="num">Tempo médio</th></tr>
    ${r.porGuiche.map((l) => `<tr><td>${esc(l.guiche)}</td><td class="num">${fmtNum(l.atendidas)}</td><td class="num">${fmtNum(l.ausentes)}</td>
      <td class="num">${fmtDuracao(l.espera_media_ms)}</td><td class="num">${fmtDuracao(l.atendimento_medio_ms)}</td></tr>`).join('') || vazio(5, 'Sem dados.')}`;

  $('#tab-rel-hora').innerHTML = `
    <tr><th>Hora</th><th class="num">Emitidas</th><th class="num">Espera média</th></tr>
    ${r.porHora.map((l) => `<tr><td>${String(l.hora).padStart(2, '0')}h</td><td class="num">${fmtNum(l.emitidas)}</td>
      <td class="num">${fmtDuracao(l.espera_media_ms)}</td></tr>`).join('') || vazio(3, 'Sem dados.')}`;

  $('#tab-rel-dia').innerHTML = `
    <tr><th>Dia</th><th class="num">Emitidas</th><th class="num">Atendimentos</th><th class="num">Ausentes</th><th class="num">Espera média</th></tr>
    ${r.porDia.map((l) => `<tr><td>${diaSemana(l.data)}, ${fmtData(l.data)}</td><td class="num">${fmtNum(l.emitidas)}</td>
      <td class="num">${fmtNum(l.atendidas)}</td><td class="num">${fmtNum(l.ausentes)}</td>
      <td class="num">${fmtDuracao(l.espera_media_ms)}</td></tr>`).join('')}`;
}

// ---------- Lista de senhas ----------
function filtrosLista() {
  const l = lerForm($('#form-lista'));
  return { ...filtrosAtuais(), ...Object.fromEntries(Object.entries(l).filter(([, v]) => v.trim() !== '')) };
}

async function carregarLista(pagina = 1) {
  try {
    const r = await req(`/admin/relatorio/senhas?${qs({ ...filtrosLista(), pagina })}`);
    paginaAtual = r.pagina;
    $('#tab-rel-senhas').innerHTML = `
      <tr><th>Código</th><th>Data</th><th>Setor</th><th>Tipo</th><th>Status</th><th>Emitida</th><th>Chamada</th>
          <th>Fim</th><th class="num">Espera</th><th class="num">Atendimento</th><th>Guichê</th><th>Atendente</th><th class="sem-impressao"></th></tr>
      ${r.senhas.map((s) => `<tr><td><b>${esc(s.codigo)}</b></td><td>${fmtData(s.data)}</td><td>${esc(s.setor)}${s.etapas ? `<br><span class="ajuda">${esc(s.etapas)}</span>` : ''}</td>
        <td>${tipoTag(s.tipo)}</td><td>${statusTag(s.status)}</td><td>${fmtHora(s.criada_em)}</td><td>${fmtHora(s.chamada_em)}</td>
        <td>${fmtHora(s.finalizada_em)}</td><td class="num">${fmtDuracao(s.espera_ms)}</td><td class="num">${fmtDuracao(s.atendimento_ms)}</td>
        <td>${esc(s.guiche ?? '—')}</td><td>${esc(s.atendente ?? '—')}</td>
        <td class="sem-impressao">${s.data === hojeISO() && ['AGUARDANDO', 'CHAMADA'].includes(s.status)
          ? `<button type="button" class="pequeno secundario icone" data-reimprimir="${s.id}" title="Reimprimir ticket de ${esc(s.codigo)} (2ª via)" aria-label="Reimprimir ticket de ${esc(s.codigo)}"><svg class="i" viewBox="0 0 24 24"><path d="M6 9V2h12v7"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/></svg></button>` : ''}</td></tr>`).join('') || vazio(13, 'Nenhuma senha encontrada.')}`;
    $('#rel-paginacao').innerHTML = r.total > r.por_pagina ? `
      <span>${fmtNum(r.total)} senhas · página ${r.pagina} de ${r.paginas}</span>
      <button type="button" class="pequeno secundario" data-pagina="${r.pagina - 1}" ${r.pagina <= 1 ? 'disabled' : ''}>← Anterior</button>
      <button type="button" class="pequeno secundario" data-pagina="${r.pagina + 1}" ${r.pagina >= r.paginas ? 'disabled' : ''}>Próxima →</button>`
      : (r.total ? `<span>${fmtNum(r.total)} senha${r.total > 1 ? 's' : ''}</span>` : '');
  } catch (e) {
    toast(e.message, true);
  }
}

// ---------- Exportação (CSV com ; e BOM: abre direto no Excel em português) ----------
function baixarCsv(nome, linhas) {
  const cel = (v) => {
    if (v == null) return '';
    const t = String(v);
    return /[;"\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  };
  const conteudo = '﻿' + linhas.map((l) => l.map(cel).join(';')).join('\r\n');
  const url = URL.createObjectURL(new Blob([conteudo], { type: 'text/csv;charset=utf-8' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: nome });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
const nomeArquivo = (base) => {
  const f = $('#form-relatorio').elements;
  return `${base}_${f.de.value}${f.ate.value !== f.de.value ? `_a_${f.ate.value}` : ''}.csv`;
};

function exportarResumo() {
  if (!dados) return toast('Gere o relatório primeiro.', true);
  const r = dados;
  const s = r.resumo;
  const L = [
    ['Relatório de atendimento - Lerote Senhas'], [descricaoFiltros()], [],
    ['RESUMO'],
    ['Emitidas', s.emitidas], ['Preferenciais', s.preferenciais], ['Atendimentos', s.atendidas], ['Ausentes', s.ausentes],
    ['Em aberto', s.em_aberto], ['Expiradas', s.expiradas], ['Espera média', duracaoPlanilha(s.espera_media_ms)],
    ['Maior espera', duracaoPlanilha(s.espera_max_ms)], ['Atendimento médio', duracaoPlanilha(s.atendimento_medio_ms)], [],
    ['POR SETOR E TIPO'],
    ['Setor', 'Tipo', 'Emitidas', 'Atendimentos', 'Ausentes', 'Em aberto', 'Expiradas', 'Espera média', 'Espera máx.', 'Atendimento médio'],
    ...r.porSetor.map((l) => [l.setor, l.tipo === 'PREF' ? 'Preferencial' : 'Geral', l.total, l.atendidas, l.ausentes, l.em_aberto,
      l.expiradas, duracaoPlanilha(l.espera_media_ms), duracaoPlanilha(l.espera_max_ms), duracaoPlanilha(l.atendimento_medio_ms)]),
    [],
    ['POR ATENDENTE'], ['Atendente', 'Atendimentos', 'Ausentes', 'Tempo médio'],
    ...r.porAtendente.map((l) => [l.atendente, l.atendidas, l.ausentes, duracaoPlanilha(l.atendimento_medio_ms)]),
    [],
    ['POR GUICHÊ'], ['Guichê', 'Atendimentos', 'Ausentes', 'Espera média', 'Tempo médio'],
    ...r.porGuiche.map((l) => [l.guiche, l.atendidas, l.ausentes, duracaoPlanilha(l.espera_media_ms), duracaoPlanilha(l.atendimento_medio_ms)]),
    [],
    ['POR HORA'], ['Hora', 'Emitidas', 'Espera média'],
    ...r.porHora.map((l) => [`${String(l.hora).padStart(2, '0')}h`, l.emitidas, duracaoPlanilha(l.espera_media_ms)]),
    [],
    ['POR DIA'], ['Dia', 'Emitidas', 'Atendimentos', 'Ausentes', 'Espera média'],
    ...r.porDia.map((l) => [fmtData(l.data), l.emitidas, l.atendidas, l.ausentes, duracaoPlanilha(l.espera_media_ms)]),
  ];
  baixarCsv(nomeArquivo('relatorio-resumo'), L);
}

async function exportarSenhas() {
  const botao = $('#rel-exportar-senhas');
  botao.disabled = true;
  try {
    const r = await req(`/admin/relatorio/senhas?${qs({ ...filtrosLista(), todas: 1 })}`);
    if (!r.senhas.length) return toast('Nenhuma senha para exportar.', true);
    baixarCsv(nomeArquivo('relatorio-senhas'), [
      ['Código', 'Data', 'Setor', 'Etapas atendidas', 'Tipo', 'Status', 'Emitida em', 'Chamada em', 'Finalizada em',
        'Espera', 'Atendimento', 'Vezes chamada', 'Guichê', 'Atendente'],
      ...r.senhas.map((s) => [s.codigo, fmtData(s.data), s.setor, s.etapas ?? '', s.tipo === 'PREF' ? 'Preferencial' : 'Geral',
        STATUS_NOME[s.status] ?? s.status, dataHoraPlanilha(s.criada_em), dataHoraPlanilha(s.chamada_em),
        dataHoraPlanilha(s.finalizada_em), duracaoPlanilha(s.espera_ms), duracaoPlanilha(s.atendimento_ms),
        s.chamadas, s.guiche ?? '', s.atendente ?? '']),
    ]);
    if (r.total > r.senhas.length) toast(`Exportadas as ${fmtNum(r.senhas.length)} mais recentes de ${fmtNum(r.total)}. Reduza o período.`, true);
  } catch (e) {
    toast(e.message, true);
  } finally {
    botao.disabled = false;
  }
}

// ---------- Geração ----------
async function gerar() {
  try {
    dados = await req(`/admin/relatorio?${qs(filtrosAtuais())}`);
    $('#rel-descricao-filtros').textContent = descricaoFiltros();
    renderResumo(dados);
    renderTabelas(dados);
    renderGraficos(dados);
    await carregarLista(1);
  } catch (e) {
    toast(e.message, true);
  }
}

/** Preenche os filtros de setor/guichê/atendente mantendo o que já estava escolhido. */
function preencherSelect(sel, itens) {
  const atual = sel.value;
  sel.innerHTML = '<option value="">Todos</option>' + itens.map((i) =>
    `<option value="${i.id}">${esc(i.nome)}${i.ativo ? '' : ' (inativo)'}</option>`).join('');
  sel.value = itens.some((i) => String(i.id) === atual) ? atual : '';
}

// ---------- API do módulo ----------
export function iniciarRelatorio(chamadaApi) {
  req = chamadaApi;
  aplicarPeriodo('hoje');

  $('#form-relatorio').addEventListener('submit', (ev) => { ev.preventDefault(); gerar(); });
  $$('[data-periodo]').forEach((b) => b.addEventListener('click', () => { aplicarPeriodo(b.dataset.periodo); gerar(); }));
  for (const nome of ['de', 'ate']) {
    $('#form-relatorio').elements[nome].addEventListener('input', () => $$('[data-periodo]').forEach((b) => b.classList.remove('ativo')));
  }
  for (const nome of ['setor', 'guiche', 'atendente', 'tipo']) {
    $('#form-relatorio').elements[nome].addEventListener('change', gerar);
  }

  let tBusca;
  $('#form-lista').addEventListener('input', () => { clearTimeout(tBusca); tBusca = setTimeout(() => carregarLista(1), 300); });
  $('#form-lista').addEventListener('submit', (ev) => { ev.preventDefault(); carregarLista(1); });
  // 2ª via do ticket na impressora do totem
  $('#tab-rel-senhas').addEventListener('click', async (ev) => {
    const b = ev.target.closest('button[data-reimprimir]');
    if (!b) return;
    b.disabled = true;
    try {
      const r = await req(`/admin/senhas/${b.dataset.reimprimir}/reimprimir`, { metodo: 'POST' });
      toast(`2ª via da ${r.codigo} enviada para a impressora.`);
    } catch (e) {
      toast(e.message, true);
    } finally {
      b.disabled = false;
    }
  });
  $('#rel-paginacao').addEventListener('click', (ev) => {
    const p = Number(ev.target.closest('[data-pagina]')?.dataset.pagina);
    if (p) carregarLista(p);
  });

  $('#rel-exportar-resumo').addEventListener('click', exportarResumo);
  $('#rel-exportar-senhas').addEventListener('click', exportarSenhas);
  $('#rel-imprimir').addEventListener('click', () => {
    if (!dados) return toast('Gere o relatório primeiro.', true);
    $('#rel-descricao-filtros').textContent = `${descricaoFiltros()} · Gerado em ${new Date().toLocaleString('pt-BR')}`;
    window.print();
  });

  ligarGraficos();
}

/** Chamado ao abrir a aba: atualiza as opções dos filtros e gera o relatório. */
export function abrirRelatorio({ setores, guiches, usuarios }) {
  const f = $('#form-relatorio').elements;
  preencherSelect(f.setor, setores);
  preencherSelect(f.guiche, guiches);
  preencherSelect(f.atendente, usuarios);
  gerar();
}
