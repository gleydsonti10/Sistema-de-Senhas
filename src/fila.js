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
  SELECT s.*, st.nome AS setor_nome, st.sigla AS setor_sigla, g.nome AS guiche_nome, et.nome AS etapa_nome
    FROM senha s
    JOIN setor st ON st.id = s.setor_id
    LEFT JOIN setor et ON et.id = s.etapa_setor_id
    LEFT JOIN guiche g ON g.id = s.guiche_id`;

/** Etapas dos setores combinados: Map(setorId -> [ids dos setores ativos que ele junta]). */
function mapaEtapas(db) {
  const m = new Map();
  for (const r of db.prepare(`
    SELECT se.setor_id, se.etapa_id FROM setor_etapa se JOIN setor st ON st.id = se.etapa_id
     WHERE st.ativo = 1 ORDER BY st.ordem, st.nome`).all()) {
    if (!m.has(r.setor_id)) m.set(r.setor_id, []);
    m.get(r.setor_id).push(r.etapa_id);
  }
  return m;
}

/** Setores em que uma senha deste setor é atendida: as etapas (setor combinado) ou o próprio setor. */
export function etapasDoSetor(db, setorId, etapas = mapaEtapas(db)) {
  return etapas.get(setorId) ?? [setorId];
}

/** Etapas em que a senha ainda precisa ser atendida (tira as já finalizadas). */
function pendentesDaSenha(db, s, etapas = mapaEtapas(db)) {
  const base = etapasDoSetor(db, s.setor_id, etapas);
  if (base.length === 1 && !s.retorno_em) return base;
  const feitas = new Set(db.prepare("SELECT setor_id FROM atendimento WHERE senha_id = ? AND status = 'FINALIZADA'")
    .all(s.id).map((r) => r.setor_id));
  return base.filter((id) => !feitas.has(id));
}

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

/**
 * Setores atendidos no guichê. Com usuarioId, só os que o usuário pode chamar
 * (cadastro do usuário; se ele não tiver nenhum setor marcado, vale todos os do guichê).
 */
export function setoresDoGuiche(db, guicheId, usuarioId = null) {
  return db.prepare(`
    SELECT st.* FROM setor st
      JOIN guiche_setor gs ON gs.setor_id = st.id
     WHERE gs.guiche_id = ? AND st.ativo = 1
       AND (? IS NULL
            OR NOT EXISTS (SELECT 1 FROM usuario_setor WHERE usuario_id = ?)
            OR st.id IN (SELECT setor_id FROM usuario_setor WHERE usuario_id = ?))
     ORDER BY st.ordem, st.nome`).all(guicheId, usuarioId, usuarioId, usuarioId);
}

/**
 * Proporção usada no guichê. Se todos os setores com gente esperando usam a mesma (própria ou padrão),
 * vale ela; se forem diferentes, vale a configuração geral.
 */
function proporcaoDoGuiche(setores, cfg) {
  const pares = setores.map((s) => `${s.proporcao_pref ?? cfg.proporcao_pref}:${s.proporcao_geral ?? cfg.proporcao_geral}`);
  if (pares.length > 0 && pares.every((p) => p === pares[0])) {
    const [pPref, pGeral] = pares[0].split(':').map(Number);
    return { pPref, pGeral };
  }
  return { pPref: cfg.proporcao_pref, pGeral: cfg.proporcao_geral };
}

/**
 * Fila do guichê na ordem em que as senhas serão chamadas, juntando todos os setores que ele atende:
 * ordem de chegada (emissão no totem) com a intercalação preferencial/geral valendo para a fila inteira.
 * Senha de setor combinado que volta da 1ª etapa retoma o lugar pela hora em que foi emitida
 * (como se estivesse nas duas filas desde que chegou): ninguém que chegou antes é ultrapassado.
 * Cada senha traz `aqui`: as etapas pendentes dela que este guichê pode atender.
 */
function filaOrdenada(db, setores, data, cfg) {
  if (setores.length === 0) return [];
  const ordemSetor = setores.map((s) => s.id);
  const etapas = mapaEtapas(db);
  const aguardando = db.prepare(`
    SELECT s.*, st.nome AS setor_nome FROM senha s JOIN setor st ON st.id = s.setor_id
     WHERE s.data = ? AND s.status = 'AGUARDANDO'
     ORDER BY s.criada_em, s.id`).all(data)
    .map((s) => ({ ...s, aqui: pendentesDaSenha(db, s, etapas).filter((id) => ordemSetor.includes(id))
      .sort((x, y) => ordemSetor.indexOf(x) - ordemSetor.indexOf(y)) }))
    .filter((s) => s.aqui.length > 0);

  const gerais = aguardando.filter((s) => s.tipo === 'GERAL');
  const prefs = aguardando.filter((s) => s.tipo === 'PREF');

  // proporção dos setores que têm gente esperando agora
  const comFila = setores.filter((st) => aguardando.some((s) => s.aqui.includes(st.id)));
  const { pPref, pGeral } = proporcaoDoGuiche(comFila, cfg);
  const marcadores = ordemSetor.map(() => '?').join(',');
  const historico = db.prepare(`
    SELECT s.tipo FROM atendimento a JOIN senha s ON s.id = a.senha_id
     WHERE a.setor_id IN (${marcadores}) AND s.data = ?
     ORDER BY a.id DESC LIMIT ?`).all(...ordemSetor, data, Math.max(pPref, pGeral) + 1).map((r) => r.tipo);

  const ordem = [];
  let g = 0;
  let p = 0;
  while (g < gerais.length || p < prefs.length) {
    let tipo;
    if (g >= gerais.length) tipo = 'PREF';
    else if (p >= prefs.length) tipo = 'GERAL';
    else tipo = decidirTipo(historico, pPref, pGeral);
    ordem.push(tipo === 'PREF' ? prefs[p++] : gerais[g++]);
    historico.unshift(tipo);
  }
  return ordem;
}

/** Próxima senha para um guichê, considerando todos os setores que ele atende. */
export function proximaDoGuiche(db, guicheId, data = hojeLocal(), usuarioId = null) {
  return filaOrdenada(db, setoresDoGuiche(db, guicheId, usuarioId), data, lerConfig(db))[0] ?? null;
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
    const fila = filaOrdenada(db, setoresDoGuiche(db, guicheId, usuarioId), data, lerConfig(db));
    const senha = senhaId ? fila.find((s) => s.id === senhaId) : fila[0];
    if (!senha) {
      throw new ErroNegocio(404, senhaId ? 'Senha não está disponível para este guichê' : 'Nenhuma senha aguardando.');
    }
    const etapa = senha.aqui[0]; // setor em que será atendida agora

    const { seq } = db.prepare('SELECT COALESCE(MAX(chamada_seq), 0) + 1 AS seq FROM senha').get();
    db.prepare(`
      UPDATE senha SET status = 'CHAMADA', chamada_em = COALESCE(chamada_em, ?), ultima_chamada_em = ?, chamada_seq = ?,
                       chamadas = 1, guiche_id = ?, usuario_id = ?, etapa_setor_id = ?, finalizada_em = NULL
       WHERE id = ?`).run(agora, agora, seq, guicheId, usuarioId, etapa, senha.id);
    db.prepare(`
      INSERT INTO atendimento (senha_id, setor_id, guiche_id, usuario_id, espera_desde, chamada_em, ultima_chamada_em, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'CHAMADA')`)
      .run(senha.id, etapa, guicheId, usuarioId, senha.retorno_em ?? senha.criada_em, agora, agora);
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
  db.prepare("UPDATE atendimento SET chamadas = chamadas + 1, ultima_chamada_em = ? WHERE senha_id = ? AND status = 'CHAMADA'")
    .run(agora, atual.id);
  return obterSenha(db, atual.id);
}

/**
 * Finaliza ou marca ausente a senha do guichê. Senha de setor combinado finalizada com etapa pendente
 * volta para a fila (status AGUARDANDO + retorno_em) na posição pela hora de chegada; o retorno traz
 * `proximaEtapa` com o(s) setor(es) que faltam. "Não compareceu" encerra tudo.
 */
export function encerrar(db, { guicheId, status, agora = Date.now() }) {
  if (!['FINALIZADA', 'AUSENTE'].includes(status)) throw new ErroNegocio(400, 'Status inválido');
  return transacao(db, () => {
    const atual = exigirAtual(db, guicheId);
    db.prepare("UPDATE atendimento SET status = ?, finalizada_em = ? WHERE senha_id = ? AND status = 'CHAMADA'")
      .run(status, agora, atual.id);
    if (status === 'FINALIZADA') {
      const falta = pendentesDaSenha(db, { ...atual, retorno_em: agora });
      if (falta.length > 0) {
        db.prepare("UPDATE senha SET status = 'AGUARDANDO', retorno_em = ?, finalizada_em = NULL WHERE id = ?").run(agora, atual.id);
        const nomes = falta.map((id) => db.prepare('SELECT nome FROM setor WHERE id = ?').get(id).nome);
        return { ...obterSenha(db, atual.id), proximaEtapa: nomes.join(', ') };
      }
    }
    db.prepare('UPDATE senha SET status = ?, finalizada_em = ? WHERE id = ?').run(status, agora, atual.id);
    return obterSenha(db, atual.id);
  });
}

/** Lista de espera dos setores do guichê, indicando qual seria a próxima pela regra. */
export function filaDoGuiche(db, guicheId, data = hojeLocal(), usuarioId = null) {
  const setores = setoresDoGuiche(db, guicheId, usuarioId);
  const nomes = new Map(setores.map((s) => [s.id, s.nome]));
  const aguardando = filaOrdenada(db, setores, data, lerConfig(db))
    .map(({ id, codigo, tipo, criada_em, retorno_em, setor_id, setor_nome, aqui }) => ({
      id, codigo, tipo, criada_em, setor_nome,
      // setor combinado: em qual setor será atendida aqui; retorno = já passou pela outra etapa
      etapa: etapasDoSetor(db, setor_id).length > 1 ? aqui.map((x) => nomes.get(x)).join(' / ') : null,
      retorno: Boolean(retorno_em),
    }));
  return { setores, aguardando, proximaId: aguardando[0]?.id ?? null };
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
    etapa: s.etapa_nome && s.etapa_setor_id !== s.setor_id ? s.etapa_nome : null,
    chamadas: s.chamadas,
    quando: s.ultima_chamada_em,
  };
}

/**
 * Tempo médio de espera do dia no setor (da retirada no totem até a primeira chamada),
 * em ms. null quando ninguém do setor foi chamado ainda hoje.
 */
export function esperaMediaDoDia(db, setorId, data = hojeLocal()) {
  // Só a 1ª etapa (espera desde a emissão), nos setores em que este setor é atendido.
  const ids = etapasDoSetor(db, setorId);
  const r = db.prepare(`
    SELECT AVG(a.chamada_em - a.espera_desde) AS media FROM atendimento a JOIN senha s ON s.id = a.senha_id
     WHERE s.data = ? AND a.espera_desde = s.criada_em AND a.setor_id IN (${ids.map(() => '?').join(',')})`)
    .get(data, ...ids);
  return r.media == null ? null : Math.round(r.media);
}

/** "menos de 1 min", "cerca de 12 min", "cerca de 1h 05min". */
export function textoEspera(ms) {
  if (ms == null) return null;
  const min = Math.round(ms / 60000);
  if (min < 1) return 'menos de 1 min';
  if (min < 60) return `cerca de ${min} min`;
  return `cerca de ${Math.floor(min / 60)}h ${String(min % 60).padStart(2, '0')}min`;
}

/** Dados que o cliente vê na página de acompanhamento (sem telefone nem ids internos). */
export function visaoPublica(db, s) {
  const etapas = mapaEtapas(db);
  const base = etapasDoSetor(db, s.setor_id, etapas);
  const pendentes = ['AGUARDANDO', 'CHAMADA'].includes(s.status) ? pendentesDaSenha(db, s, etapas) : [];

  let aFrente = null;
  if (s.status === 'AGUARDANDO') {
    // Aproximado: quem espera por algum dos mesmos setores e chegou antes.
    const antes = (o) => o.criada_em < s.criada_em || (o.criada_em === s.criada_em && o.id < s.id);
    aFrente = db.prepare("SELECT * FROM senha WHERE data = ? AND status = 'AGUARDANDO' AND id <> ?").all(s.data, s.id)
      .filter((o) => antes(o) && pendentesDaSenha(db, o, etapas).some((id) => pendentes.includes(id))).length;
  }

  let etapasInfo = null;
  if (base.length > 1) {
    const feitas = new Set(db.prepare("SELECT setor_id FROM atendimento WHERE senha_id = ? AND status = 'FINALIZADA'")
      .all(s.id).map((r) => r.setor_id));
    etapasInfo = base.map((id) => ({
      setor: db.prepare('SELECT nome FROM setor WHERE id = ?').get(id).nome,
      situacao: feitas.has(id) ? 'CONCLUIDA' : (s.status === 'CHAMADA' && s.etapa_setor_id === id ? 'EM_ATENDIMENTO' : 'PENDENTE'),
    }));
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
    etapas: etapasInfo,
    esperaMedia: s.retorno_em ? null : textoEspera(esperaMediaDoDia(db, s.setor_id, s.data)),
    whatsapp: Boolean(s.telefone),
  };
}

/** Senhas de dias anteriores que ficaram abertas são expiradas. */
export function expirarAntigas(db, data = hojeLocal()) {
  db.prepare(`UPDATE atendimento SET status = 'EXPIRADA'
               WHERE status = 'CHAMADA' AND senha_id IN (SELECT id FROM senha WHERE data < ?)`).run(data);
  const r = db.prepare("UPDATE senha SET status = 'EXPIRADA' WHERE status IN ('AGUARDANDO', 'CHAMADA') AND data < ?").run(data);
  return r.changes;
}
