// Consultas do relatório do Admin (resumo, quebras e lista detalhada de senhas).
import { ErroNegocio } from './erros.js';
import { hojeLocal } from './fila.js';
import { dataISO, inteiro } from './validacao.js';

const STATUS = ['AGUARDANDO', 'CHAMADA', 'FINALIZADA', 'AUSENTE', 'EXPIRADA'];
const TIPOS = ['GERAL', 'PREF'];
const MAX_DIAS = 366;
export const LIMITE_EXPORTACAO = 50000;

// Esperas e durações vêm de cada atendimento (etapa): senha de setor combinado tem um por setor.
const ESPERA = 'a.chamada_em - a.espera_desde';
const ATENDIMENTO = "CASE WHEN a.status = 'FINALIZADA' THEN a.finalizada_em - a.chamada_em END";

/**
 * Valida os filtros vindos da query string e monta dois WHERE:
 * - `where` (tabela senha s): emissão, situação da senha;
 * - `whereAtend` (atendimento a JOIN senha s): atendimentos, esperas, guichês e atendentes.
 * Filtros: de, ate (AAAA-MM-DD), setor, guiche, atendente (ids), tipo (GERAL|PREF).
 * Filtro de setor: senhas emitidas para ele ou para um setor combinado que passa por ele;
 * atendimentos feitos nele (ou de senhas emitidas para ele).
 */
export function lerFiltros(q = {}) {
  const de = q.de ? dataISO(q.de, 'Data inicial') : hojeLocal();
  const ate = q.ate ? dataISO(q.ate, 'Data final') : de;
  if (ate < de) throw new ErroNegocio(400, 'A data final deve ser igual ou posterior à data inicial.');
  const dias = (Date.parse(`${ate}T00:00:00Z`) - Date.parse(`${de}T00:00:00Z`)) / 86400000 + 1;
  if (dias > MAX_DIAS) throw new ErroNegocio(400, `O período pode ter no máximo ${MAX_DIAS} dias.`);

  const f = {
    de,
    ate,
    setor: inteiro(q.setor, 'Setor', { min: 1, opcional: true }),
    guiche: inteiro(q.guiche, 'Guichê', { min: 1, opcional: true }),
    atendente: inteiro(q.atendente, 'Atendente', { min: 1, opcional: true }),
    tipo: q.tipo || null,
  };
  if (f.tipo && !TIPOS.includes(f.tipo)) throw new ErroNegocio(400, 'Tipo inválido');

  const cond = ['s.data BETWEEN ? AND ?'];
  const params = [de, ate];
  const condA = ['s.data BETWEEN ? AND ?'];
  const paramsA = [de, ate];
  if (f.setor) {
    cond.push('(s.setor_id = ? OR EXISTS (SELECT 1 FROM setor_etapa se WHERE se.setor_id = s.setor_id AND se.etapa_id = ?))');
    params.push(f.setor, f.setor);
    condA.push('(a.setor_id = ? OR s.setor_id = ?)');
    paramsA.push(f.setor, f.setor);
  }
  if (f.guiche) {
    cond.push('EXISTS (SELECT 1 FROM atendimento ax WHERE ax.senha_id = s.id AND ax.guiche_id = ?)');
    params.push(f.guiche);
    condA.push('a.guiche_id = ?');
    paramsA.push(f.guiche);
  }
  if (f.atendente) {
    cond.push('EXISTS (SELECT 1 FROM atendimento ax WHERE ax.senha_id = s.id AND ax.usuario_id = ?)');
    params.push(f.atendente);
    condA.push('a.usuario_id = ?');
    paramsA.push(f.atendente);
  }
  if (f.tipo) {
    cond.push('s.tipo = ?'); params.push(f.tipo);
    condA.push('s.tipo = ?'); paramsA.push(f.tipo);
  }
  return { filtros: f, where: cond.join(' AND '), params, whereAtend: condA.join(' AND '), paramsAtend: paramsA };
}

/** Todas as datas AAAA-MM-DD entre de e ate (inclusive). */
function diasDoPeriodo(de, ate) {
  const out = [];
  for (let t = Date.parse(`${de}T00:00:00Z`); t <= Date.parse(`${ate}T00:00:00Z`); t += 86400000) {
    out.push(new Date(t).toISOString().slice(0, 10));
  }
  return out;
}

export function gerarRelatorio(db, query) {
  const { filtros, where, params, whereAtend, paramsAtend } = lerFiltros(query);
  const FROM_A = `FROM atendimento a JOIN senha s ON s.id = a.senha_id WHERE ${whereAtend}`;

  const senhas = db.prepare(`
    SELECT COUNT(*) AS emitidas,
           COALESCE(SUM(s.status = 'FINALIZADA'), 0) AS senhas_concluidas,
           COALESCE(SUM(s.status IN ('AGUARDANDO', 'CHAMADA')), 0) AS em_aberto,
           COALESCE(SUM(s.status = 'EXPIRADA'), 0)   AS expiradas,
           COALESCE(SUM(s.tipo = 'PREF'), 0)         AS preferenciais
      FROM senha s WHERE ${where}`).get(...params);
  const atend = db.prepare(`
    SELECT COALESCE(SUM(a.status = 'FINALIZADA'), 0) AS atendidas,
           COALESCE(SUM(a.status = 'AUSENTE'), 0)    AS ausentes,
           AVG(${ESPERA}) AS espera_media_ms,
           MAX(${ESPERA}) AS espera_max_ms,
           AVG(${ATENDIMENTO}) AS atendimento_medio_ms
      ${FROM_A}`).get(...paramsAtend);
  const resumo = { ...senhas, ...atend };

  // Por setor: emitidas pelo setor escolhido no totem; atendimentos pelo setor em que aconteceram.
  const linhas = new Map();
  const linha = (l) => {
    const k = `${l.setor_id}|${l.tipo}`;
    if (!linhas.has(k)) {
      linhas.set(k, { setor: l.setor, ordem: l.ordem, tipo: l.tipo, total: 0, atendidas: 0, ausentes: 0, em_aberto: 0,
        expiradas: 0, espera_media_ms: null, espera_max_ms: null, atendimento_medio_ms: null });
    }
    return linhas.get(k);
  };
  for (const l of db.prepare(`
    SELECT s.setor_id, st.nome AS setor, st.ordem, s.tipo, COUNT(*) AS total,
           SUM(s.status IN ('AGUARDANDO', 'CHAMADA')) AS em_aberto, SUM(s.status = 'EXPIRADA') AS expiradas
      FROM senha s JOIN setor st ON st.id = s.setor_id WHERE ${where}
     GROUP BY s.setor_id, s.tipo`).all(...params)) {
    Object.assign(linha(l), { total: l.total, em_aberto: l.em_aberto, expiradas: l.expiradas });
  }
  for (const l of db.prepare(`
    SELECT a.setor_id, st.nome AS setor, st.ordem, s.tipo,
           SUM(a.status = 'FINALIZADA') AS atendidas, SUM(a.status = 'AUSENTE') AS ausentes,
           AVG(${ESPERA}) AS espera_media_ms, MAX(${ESPERA}) AS espera_max_ms, AVG(${ATENDIMENTO}) AS atendimento_medio_ms
      FROM atendimento a JOIN senha s ON s.id = a.senha_id JOIN setor st ON st.id = a.setor_id
     WHERE ${whereAtend}
     GROUP BY a.setor_id, s.tipo`).all(...paramsAtend)) {
    const { setor_id: _s, setor: _n, ordem: _o, tipo: _t, ...valores } = l;
    Object.assign(linha(l), valores);
  }
  const porSetor = [...linhas.values()]
    .sort((x, y) => x.ordem - y.ordem || x.setor.localeCompare(y.setor) || x.tipo.localeCompare(y.tipo))
    .map(({ ordem: _o, ...l }) => l);

  const porAtendente = db.prepare(`
    SELECT u.nome AS atendente,
           SUM(a.status = 'FINALIZADA') AS atendidas,
           SUM(a.status = 'AUSENTE')    AS ausentes,
           AVG(${ATENDIMENTO}) AS atendimento_medio_ms
      FROM atendimento a JOIN senha s ON s.id = a.senha_id JOIN usuario u ON u.id = a.usuario_id
     WHERE ${whereAtend} AND a.status IN ('FINALIZADA', 'AUSENTE')
     GROUP BY u.id ORDER BY atendidas DESC, u.nome`).all(...paramsAtend);

  const porGuiche = db.prepare(`
    SELECT g.nome AS guiche,
           SUM(a.status = 'FINALIZADA') AS atendidas,
           SUM(a.status = 'AUSENTE')    AS ausentes,
           AVG(${ESPERA}) AS espera_media_ms,
           AVG(${ATENDIMENTO}) AS atendimento_medio_ms
      FROM atendimento a JOIN senha s ON s.id = a.senha_id JOIN guiche g ON g.id = a.guiche_id
     WHERE ${whereAtend} AND a.status IN ('FINALIZADA', 'AUSENTE')
     GROUP BY g.id ORDER BY g.nome`).all(...paramsAtend);

  // Por hora: emitidas pela hora da emissão; espera pela hora em que a espera começou.
  const horaDe = (col) => `CAST(strftime('%H', ${col} / 1000, 'unixepoch', 'localtime') AS INTEGER)`;
  const esperaHora = new Map(db.prepare(`
    SELECT ${horaDe('a.espera_desde')} AS hora, AVG(${ESPERA}) AS espera_media_ms ${FROM_A} GROUP BY hora`)
    .all(...paramsAtend).map((l) => [l.hora, l.espera_media_ms]));
  const porHora = db.prepare(`
    SELECT ${horaDe('s.criada_em')} AS hora, COUNT(*) AS emitidas
      FROM senha s WHERE ${where}
     GROUP BY hora ORDER BY hora`).all(...params)
    .map((l) => ({ ...l, espera_media_ms: esperaHora.get(l.hora) ?? null }));

  // Dias sem movimento entram com zero, para o gráfico não "pular" datas.
  const emitidasDia = new Map(db.prepare(`SELECT s.data, COUNT(*) AS emitidas FROM senha s WHERE ${where} GROUP BY s.data`)
    .all(...params).map((l) => [l.data, l.emitidas]));
  const atendDia = new Map(db.prepare(`
    SELECT s.data, SUM(a.status = 'FINALIZADA') AS atendidas, SUM(a.status = 'AUSENTE') AS ausentes,
           AVG(${ESPERA}) AS espera_media_ms
      ${FROM_A} GROUP BY s.data`).all(...paramsAtend).map((l) => [l.data, l]));
  const porDia = diasDoPeriodo(filtros.de, filtros.ate).map((data) => ({
    data,
    emitidas: emitidasDia.get(data) ?? 0,
    atendidas: atendDia.get(data)?.atendidas ?? 0,
    ausentes: atendDia.get(data)?.ausentes ?? 0,
    espera_media_ms: atendDia.get(data)?.espera_media_ms ?? null,
  }));

  return { ...filtros, resumo, porSetor, porAtendente, porGuiche, porHora, porDia };
}

/**
 * Lista senha a senha. Filtros extras: status, busca (parte do código), pagina, por_pagina.
 * Com todas=1 devolve tudo (até LIMITE_EXPORTACAO), para exportar.
 */
export function listarSenhas(db, query = {}) {
  const { where, params } = lerFiltros(query);
  let cond = where;
  const p = [...params];
  if (query.status) {
    if (!STATUS.includes(query.status)) throw new ErroNegocio(400, 'Status inválido');
    cond += ' AND s.status = ?';
    p.push(query.status);
  }
  if (query.busca) {
    const busca = String(query.busca).trim().slice(0, 20).replace(/[\\%_]/g, (c) => `\\${c}`);
    if (busca) { cond += " AND s.codigo LIKE ? ESCAPE '\\'"; p.push(`%${busca}%`); }
  }

  const total = db.prepare(`SELECT COUNT(*) AS n FROM senha s WHERE ${cond}`).get(...p).n;
  const todas = query.todas === '1' || query.todas === 1 || query.todas === true;
  const porPagina = todas ? LIMITE_EXPORTACAO : inteiro(query.por_pagina ?? 50, 'Itens por página', { min: 10, max: 200 });
  const pagina = todas ? 1 : inteiro(query.pagina ?? 1, 'Página', { min: 1 });

  // Setor combinado: espera e atendimento somam as etapas; guichê/atendente/etapas listam na ordem ("A → B").
  const etapasDe = (expr, join = '') => `(SELECT group_concat(nome, ' → ') FROM (
      SELECT ${expr} AS nome FROM atendimento a ${join} WHERE a.senha_id = s.id ORDER BY a.id))`;
  const senhas = db.prepare(`
    SELECT s.id, s.codigo, s.data, s.tipo, s.status,
           s.criada_em, s.chamada_em, s.finalizada_em,
           (SELECT SUM(chamadas) FROM atendimento a WHERE a.senha_id = s.id) AS chamadas,
           (SELECT SUM(${ESPERA}) FROM atendimento a WHERE a.senha_id = s.id) AS espera_ms,
           (SELECT SUM(a.finalizada_em - a.chamada_em) FROM atendimento a
             WHERE a.senha_id = s.id AND a.status = 'FINALIZADA') AS atendimento_ms,
           st.nome AS setor,
           CASE WHEN EXISTS (SELECT 1 FROM setor_etapa WHERE setor_id = s.setor_id)
                THEN ${etapasDe('se.nome', 'JOIN setor se ON se.id = a.setor_id')} END AS etapas,
           ${etapasDe('g.nome', 'JOIN guiche g ON g.id = a.guiche_id')} AS guiche,
           ${etapasDe('u.nome', 'JOIN usuario u ON u.id = a.usuario_id')} AS atendente
      FROM senha s
      JOIN setor st ON st.id = s.setor_id
     WHERE ${cond}
     ORDER BY s.criada_em DESC, s.id DESC
     LIMIT ? OFFSET ?`).all(...p, porPagina, (pagina - 1) * porPagina)
    .map((l) => ({ ...l, chamadas: l.chamadas ?? 0 }));

  return { total, pagina, por_pagina: porPagina, paginas: Math.max(1, Math.ceil(total / porPagina)), senhas };
}
