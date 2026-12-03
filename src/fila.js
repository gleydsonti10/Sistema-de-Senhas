import { randomBytes } from 'node:crypto';
import { transacao, lerConfig } from './db.js';
import { ErroNegocio } from './erros.js';

export const TIPOS = ['GERAL', 'PREF'];

/** Data local no formato AAAA-MM-DD (a numeração reinicia por dia). */
export function hojeLocal(d = new Date()) {
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${mm}-${dd}`;
}

/**
 * Regra de intercalação. Só é usada quando há senhas GERAL e PREF aguardando.
 * ultimosTipos: tipos das últimas senhas chamadas no setor, da mais recente para a mais antiga.
 * pPref / pGeral: "pPref preferenciais a cada pGeral gerais".
 */
export function decidirTipo(ultimosTipos, pPref, pGeral) {
  if (ultimosTipos.length === 0) return 'PREF'; // começa pela preferencial
  const ultimo = ultimosTipos[0];
  let sequencia = 0;
  for (const t of ultimosTipos) {
    if (t !== ultimo) break;
    sequencia++;
  }
  if (ultimo === 'PREF') return sequencia < pPref ? 'PREF' : 'GERAL';
  return sequencia < pGeral ? 'GERAL' : 'PREF';
}

const SQL_SENHA = `
  SELECT s.*, st.nome AS setor_nome, st.sigla AS setor_sigla, g.nome AS guiche_nome
    FROM senha s
    JOIN setor st ON st.id = s.setor_id
    LEFT JOIN guiche g ON g.id = s.guiche_id`;

export function obterSenha(db, id) {
  return db.prepare(`${SQL_SENHA} WHERE s.id = ?`).get(id);
}

export function obterSenhaPorToken(db, token) {
  return db.prepare(`${SQL_SENHA} WHERE s.token_publico = ?`).get(token);
}

export function emitirSenha(db, { setorId, tipo, agora = Date.now() }) {
  if (!TIPOS.includes(tipo)) throw new ErroNegocio(400, 'Tipo de senha inválido');
  const setor = db.prepare('SELECT * FROM setor WHERE id = ? AND ativo = 1').get(setorId);
  if (!setor) throw new ErroNegocio(404, 'Setor não encontrado ou inativo');
  const data = hojeLocal(new Date(agora));
  const { prefixo_senha: prefixo } = lerConfig(db);

  return transacao(db, () => {
    // Numeração única no dia para todos os setores e tipos: LE001, LE002, ...
    db.prepare(`
      INSERT INTO contador (data, setor_id, tipo, ultimo) VALUES (?, 0, 'TODOS', 1)
      ON CONFLICT (data, setor_id, tipo) DO UPDATE SET ultimo = ultimo + 1`).run(data);
    const { ultimo } = db.prepare("SELECT ultimo FROM contador WHERE data = ? AND setor_id = 0 AND tipo = 'TODOS'")
      .get(data);

    const codigo = `${prefixo}${String(ultimo).padStart(3, '0')}`;
    const token = randomBytes(12).toString('base64url');
    const r = db.prepare(`
      INSERT INTO senha (codigo, setor_id, tipo, numero, data, status, token_publico, criada_em)
      VALUES (?, ?, ?, ?, ?, 'AGUARDANDO', ?, ?)`).run(codigo, setor.id, tipo, ultimo, data, token, agora);
    return obterSenha(db, r.lastInsertRowid);
  });
}

export function setoresDoGuiche(db, guicheId) {
  return db.prepare(`
    SELECT st.* FROM setor st
      JOIN guiche_setor gs ON gs.setor_id = st.id
     WHERE gs.guiche_id = ? AND st.ativo = 1
     ORDER BY st.ordem, st.nome`).all(guicheId);
}

function candidatoDoSetor(db, setor, data, cfg) {
  const maisAntiga = (tipo) => db.prepare(`
    SELECT * FROM senha
     WHERE setor_id = ? AND data = ? AND status = 'AGUARDANDO' AND tipo = ?
     ORDER BY criada_em, id LIMIT 1`).get(setor.id, data, tipo);

  const geral = maisAntiga('GERAL');
  const pref = maisAntiga('PREF');
  if (!geral || !pref) return geral || pref || null;

  const pPref = setor.proporcao_pref ?? cfg.proporcao_pref;
  const pGeral = setor.proporcao_geral ?? cfg.proporcao_geral;
  const historico = db.prepare(`
    SELECT tipo FROM senha
     WHERE setor_id = ? AND data = ? AND chamada_seq IS NOT NULL
     ORDER BY chamada_seq DESC LIMIT ?`).all(setor.id, data, Math.max(pPref, pGeral) + 1).map((r) => r.tipo);

  return decidirTipo(historico, pPref, pGeral) === 'PREF' ? pref : geral;
}

/** Próxima senha para um guichê, considerando todos os setores que ele atende. */
export function proximaDoGuiche(db, guicheId, data = hojeLocal()) {
  const cfg = lerConfig(db);
  let melhor = null;
  for (const setor of setoresDoGuiche(db, guicheId)) {
    const c = candidatoDoSetor(db, setor, data, cfg);
    if (c && (!melhor || c.criada_em < melhor.criada_em)) melhor = c;
  }
  return melhor;
}

export function senhaAtualDoGuiche(db, guicheId) {
  return db.prepare(`${SQL_SENHA} WHERE s.guiche_id = ? AND s.status = 'CHAMADA' ORDER BY s.chamada_em DESC LIMIT 1`)
    .get(guicheId);
}

function exigirGuicheAtivo(db, guicheId) {
  const g = db.prepare('SELECT * FROM guiche WHERE id = ? AND ativo = 1').get(guicheId);
  if (!g) throw new ErroNegocio(403, 'Guichê inativo ou inexistente');
  return g;
}

/** Chama a próxima senha (ou uma senha específica, se senhaId for informado). */
export function chamar(db, { guicheId, usuarioId, senhaId = null, agora = Date.now() }) {
  return transacao(db, () => {
    exigirGuicheAtivo(db, guicheId);
    const atual = senhaAtualDoGuiche(db, guicheId);
    if (atual) throw new ErroNegocio(409, `Finalize ou marque como ausente a senha ${atual.codigo} antes de chamar outra.`);

    const data = hojeLocal(new Date(agora));
    let senha;
    if (senhaId) {
      const setorIds = setoresDoGuiche(db, guicheId).map((s) => s.id);
      senha = db.prepare("SELECT * FROM senha WHERE id = ? AND status = 'AGUARDANDO' AND data = ?").get(senhaId, data);
      if (!senha || !setorIds.includes(senha.setor_id)) throw new ErroNegocio(404, 'Senha não está disponível para este guichê');
    } else {
      senha = proximaDoGuiche(db, guicheId, data);
      if (!senha) throw new ErroNegocio(404, 'Nenhuma senha aguardando.');
    }

    const { seq } = db.prepare('SELECT COALESCE(MAX(chamada_seq), 0) + 1 AS seq FROM senha').get();
    db.prepare(`
      UPDATE senha SET status = 'CHAMADA', chamada_em = ?, ultima_chamada_em = ?, chamada_seq = ?,
                       chamadas = 1, guiche_id = ?, usuario_id = ?
       WHERE id = ?`).run(agora, agora, seq, guicheId, usuarioId, senha.id);
    return obterSenha(db, senha.id);
  });
}

function exigirAtual(db, guicheId) {
  const atual = senhaAtualDoGuiche(db, guicheId);
  if (!atual) throw new ErroNegocio(404, 'Nenhuma senha em atendimento neste guichê.');
  return atual;
}

export function rechamar(db, { guicheId, agora = Date.now() }) {
  const atual = exigirAtual(db, guicheId);
  db.prepare('UPDATE senha SET chamadas = chamadas + 1, ultima_chamada_em = ? WHERE id = ?').run(agora, atual.id);
  return obterSenha(db, atual.id);
}

export function encerrar(db, { guicheId, status, agora = Date.now() }) {
  if (!['FINALIZADA', 'AUSENTE'].includes(status)) throw new ErroNegocio(400, 'Status inválido');
  const atual = exigirAtual(db, guicheId);
  db.prepare('UPDATE senha SET status = ?, finalizada_em = ? WHERE id = ?').run(status, agora, atual.id);
  return obterSenha(db, atual.id);
}

/** Lista de espera dos setores do guichê, indicando qual seria a próxima pela regra. */
export function filaDoGuiche(db, guicheId, data = hojeLocal()) {
  const setores = setoresDoGuiche(db, guicheId);
  if (setores.length === 0) return { setores, aguardando: [], proximaId: null };
  const marcadores = setores.map(() => '?').join(',');
  const aguardando = db.prepare(`
    SELECT s.id, s.codigo, s.tipo, s.criada_em, st.nome AS setor_nome
      FROM senha s JOIN setor st ON st.id = s.setor_id
     WHERE s.data = ? AND s.status = 'AGUARDANDO' AND s.setor_id IN (${marcadores})
     ORDER BY s.criada_em, s.id`).all(data, ...setores.map((s) => s.id));
  return { setores, aguardando, proximaId: proximaDoGuiche(db, guicheId, data)?.id ?? null };
}

/** Quantidade aguardando por setor/tipo (para totem, painel e guichês). */
export function resumoFila(db, data = hojeLocal()) {
  return db.prepare(`
    SELECT st.id, st.nome, st.sigla,
           COALESCE(SUM(s.tipo = 'GERAL'), 0) AS geral,
           COALESCE(SUM(s.tipo = 'PREF'), 0)  AS pref
      FROM setor st
      LEFT JOIN senha s ON s.setor_id = st.id AND s.data = ? AND s.status = 'AGUARDANDO'
     WHERE st.ativo = 1
     GROUP BY st.id ORDER BY st.ordem, st.nome`).all(data);
}

export function ultimasChamadas(db, limite = 6, data = hojeLocal()) {
  return db.prepare(`${SQL_SENHA}
     WHERE s.data = ? AND s.chamada_em IS NOT NULL
     ORDER BY s.ultima_chamada_em DESC LIMIT ?`).all(data, limite).map(visaoPainel);
}

export function visaoPainel(s) {
  return {
    id: s.id,
    codigo: s.codigo,
    tipo: s.tipo,
    setor: s.setor_nome,
    guiche: s.guiche_nome,
    chamadas: s.chamadas,
    quando: s.ultima_chamada_em,
  };
}

/** Dados que o cliente vê na página de acompanhamento (sem telefone nem ids internos). */
export function visaoPublica(db, s) {
  let aFrente = null;
  if (s.status === 'AGUARDANDO') {
    aFrente = db.prepare(`
      SELECT COUNT(*) AS n FROM senha
       WHERE setor_id = ? AND data = ? AND status = 'AGUARDANDO' AND criada_em < ?`)
      .get(s.setor_id, s.data, s.criada_em).n;
  }
  return {
    codigo: s.codigo,
    tipo: s.tipo,
    setor: s.setor_nome,
    status: s.status,
    guiche: s.guiche_nome,
    criadaEm: s.criada_em,
    chamadaEm: s.chamada_em,
    aFrente,
    whatsapp: Boolean(s.telefone),
  };
}

/** Senhas de dias anteriores que ficaram abertas são expiradas. */
export function expirarAntigas(db, data = hojeLocal()) {
  const r = db.prepare("UPDATE senha SET status = 'EXPIRADA' WHERE status IN ('AGUARDANDO', 'CHAMADA') AND data < ?").run(data);
  return r.changes;
}
