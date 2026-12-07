import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { hashSenha } from './auth.js';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS setor (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  nome            TEXT    NOT NULL,
  sigla           TEXT    NOT NULL UNIQUE,
  ordem           INTEGER NOT NULL DEFAULT 0,
  proporcao_pref  INTEGER,            -- NULL = usa a configuração geral
  proporcao_geral INTEGER,            -- NULL = usa a configuração geral
  ativo           INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS guiche (
  id    INTEGER PRIMARY KEY AUTOINCREMENT,
  nome  TEXT    NOT NULL UNIQUE,
  ativo INTEGER NOT NULL DEFAULT 1
);

-- Setor combinado (ex.: "Livros / Fardamentos"): uma senha atendida em cada um destes setores,
-- em qualquer ordem. Setor sem linhas aqui é um setor comum.
CREATE TABLE IF NOT EXISTS setor_etapa (
  setor_id INTEGER NOT NULL REFERENCES setor(id) ON DELETE CASCADE,
  etapa_id INTEGER NOT NULL REFERENCES setor(id) ON DELETE CASCADE,
  PRIMARY KEY (setor_id, etapa_id)
);

-- Quais setores cada guichê atende
CREATE TABLE IF NOT EXISTS guiche_setor (
  guiche_id INTEGER NOT NULL REFERENCES guiche(id) ON DELETE CASCADE,
  setor_id  INTEGER NOT NULL REFERENCES setor(id)  ON DELETE CASCADE,
  PRIMARY KEY (guiche_id, setor_id)
);

CREATE TABLE IF NOT EXISTS usuario (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  nome       TEXT    NOT NULL,
  login      TEXT    NOT NULL UNIQUE COLLATE NOCASE,
  senha_hash TEXT    NOT NULL,
  perfil     TEXT    NOT NULL CHECK (perfil IN ('ADMIN', 'ATENDENTE')),
  ativo      INTEGER NOT NULL DEFAULT 1
);

-- Setores que cada usuário pode chamar (nenhum = todos os setores do guichê)
CREATE TABLE IF NOT EXISTS usuario_setor (
  usuario_id INTEGER NOT NULL REFERENCES usuario(id) ON DELETE CASCADE,
  setor_id   INTEGER NOT NULL REFERENCES setor(id)   ON DELETE CASCADE,
  PRIMARY KEY (usuario_id, setor_id)
);

CREATE TABLE IF NOT EXISTS sessao (
  token      TEXT    PRIMARY KEY,
  usuario_id INTEGER NOT NULL REFERENCES usuario(id) ON DELETE CASCADE,
  guiche_id  INTEGER REFERENCES guiche(id),
  expira_em  INTEGER NOT NULL
);

-- Numeração diária (linha setor_id = 0 / tipo = 'TODOS' = sequência única do dia)
CREATE TABLE IF NOT EXISTS contador (
  data     TEXT    NOT NULL,
  setor_id INTEGER NOT NULL,
  tipo     TEXT    NOT NULL,
  ultimo   INTEGER NOT NULL,
  PRIMARY KEY (data, setor_id, tipo)
);

CREATE TABLE IF NOT EXISTS senha (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  codigo            TEXT    NOT NULL,
  setor_id          INTEGER NOT NULL REFERENCES setor(id),
  tipo              TEXT    NOT NULL CHECK (tipo IN ('GERAL', 'PREF')),
  numero            INTEGER NOT NULL,
  data              TEXT    NOT NULL,          -- AAAA-MM-DD (dia local da emissão)
  status            TEXT    NOT NULL CHECK (status IN ('AGUARDANDO', 'CHAMADA', 'FINALIZADA', 'AUSENTE', 'EXPIRADA')),
  token_publico     TEXT    NOT NULL UNIQUE,   -- usado no link do QR code
  telefone          TEXT,
  criada_em         INTEGER NOT NULL,          -- epoch ms
  chamada_em        INTEGER,                   -- primeira chamada
  ultima_chamada_em INTEGER,                   -- última (re)chamada
  chamada_seq       INTEGER,                   -- ordem global das chamadas (para intercalação)
  chamadas          INTEGER NOT NULL DEFAULT 0,
  finalizada_em     INTEGER,
  guiche_id         INTEGER REFERENCES guiche(id),
  usuario_id        INTEGER REFERENCES usuario(id),
  etapa_setor_id    INTEGER REFERENCES setor(id),  -- setor em que está/foi atendida por último (setor combinado)
  retorno_em        INTEGER                        -- voltou para a fila da próxima etapa (passa na frente de todos)
);
CREATE INDEX IF NOT EXISTS idx_senha_fila   ON senha (data, setor_id, status, tipo, criada_em);
CREATE INDEX IF NOT EXISTS idx_senha_guiche ON senha (guiche_id, status);
CREATE INDEX IF NOT EXISTS idx_senha_seq    ON senha (setor_id, data, chamada_seq);

-- Cada atendimento (etapa) de uma senha: base do relatório. Senha comum tem um; combinada, um por setor.
CREATE TABLE IF NOT EXISTS atendimento (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  senha_id          INTEGER NOT NULL REFERENCES senha(id) ON DELETE CASCADE,
  setor_id          INTEGER NOT NULL REFERENCES setor(id),
  guiche_id         INTEGER REFERENCES guiche(id),
  usuario_id        INTEGER REFERENCES usuario(id),
  espera_desde      INTEGER NOT NULL,           -- emissão (1ª etapa) ou fim da etapa anterior
  chamada_em        INTEGER NOT NULL,
  ultima_chamada_em INTEGER NOT NULL,
  chamadas          INTEGER NOT NULL DEFAULT 1,
  finalizada_em     INTEGER,
  status            TEXT    NOT NULL CHECK (status IN ('CHAMADA', 'FINALIZADA', 'AUSENTE', 'EXPIRADA'))
);
CREATE INDEX IF NOT EXISTS idx_atend_senha ON atendimento (senha_id, status);
CREATE INDEX IF NOT EXISTS idx_atend_setor ON atendimento (setor_id, id);

CREATE TABLE IF NOT EXISTS config (
  chave TEXT PRIMARY KEY,
  valor TEXT
);
`;

export const CONFIG_PADRAO = {
  empresa_nome: 'Colégio Lerote',
  prefixo_senha: 'LE',
  proporcao_pref: '1',
  proporcao_geral: '2',
  impressao_modo: 'navegador', // navegador | rede | nenhuma
  impressora_host: '',
  impressora_porta: '9100',
  url_publica: '',
  mensagem_ticket: 'Aguarde ser chamado no painel.',
};

export function abrirBanco(arquivo) {
  if (arquivo !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(arquivo)), { recursive: true });
  const db = new DatabaseSync(arquivo);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  const tinhaAtendimento = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'atendimento'").get());
  db.exec(SCHEMA);
  migrar(db, { tinhaAtendimento });

  const insCfg = db.prepare('INSERT OR IGNORE INTO config (chave, valor) VALUES (?, ?)');
  for (const [k, v] of Object.entries(CONFIG_PADRAO)) insCfg.run(k, v);

  popularInicial(db);
  return db;
}

/** Ajustes em bancos criados por versões anteriores. */
function migrar(db, { tinhaAtendimento }) {
  const colunas = (tabela) => db.prepare(`PRAGMA table_info(${tabela})`).all().map((c) => c.name);
  // "Senhas que chama" (07/12/2026) foi substituído pelos setores do usuário (usuario_setor).
  if (colunas('usuario').includes('tipo_senha')) db.exec('ALTER TABLE usuario DROP COLUMN tipo_senha');

  // Setor combinado (07/12/2026)
  const colSenha = colunas('senha');
  if (!colSenha.includes('etapa_setor_id')) db.exec('ALTER TABLE senha ADD COLUMN etapa_setor_id INTEGER REFERENCES setor(id)');
  if (!colSenha.includes('retorno_em')) db.exec('ALTER TABLE senha ADD COLUMN retorno_em INTEGER');
  if (!tinhaAtendimento) {
    // Senhas já chamadas antes desta versão viram um atendimento cada (relatório continua igual).
    db.exec(`
      INSERT INTO atendimento (senha_id, setor_id, guiche_id, usuario_id, espera_desde, chamada_em,
                               ultima_chamada_em, chamadas, finalizada_em, status)
      SELECT id, setor_id, guiche_id, usuario_id, criada_em, chamada_em,
             COALESCE(ultima_chamada_em, chamada_em), MAX(chamadas, 1), finalizada_em,
             CASE WHEN status IN ('CHAMADA', 'FINALIZADA', 'AUSENTE') THEN status ELSE 'EXPIRADA' END
        FROM senha WHERE chamada_em IS NOT NULL ORDER BY chamada_seq, id`);
    db.exec('UPDATE senha SET etapa_setor_id = setor_id WHERE chamada_em IS NOT NULL AND etapa_setor_id IS NULL');
  }
}

export function transacao(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

export function lerConfig(db) {
  const cfg = { ...CONFIG_PADRAO };
  for (const { chave, valor } of db.prepare('SELECT chave, valor FROM config').all()) cfg[chave] = valor;
  cfg.proporcao_pref = Number(cfg.proporcao_pref) || 1;
  cfg.proporcao_geral = Number(cfg.proporcao_geral) || 1;
  cfg.impressora_porta = Number(cfg.impressora_porta) || 9100;
  return cfg;
}

/** Dados iniciais na primeira execução: admin, setores Vendas/Caixa e 5 guichês. */
function popularInicial(db) {
  const { n } = db.prepare('SELECT COUNT(*) AS n FROM usuario').get();
  if (n > 0) return;

  transacao(db, () => {
    db.prepare("INSERT INTO usuario (nome, login, senha_hash, perfil) VALUES ('Administrador', 'admin', ?, 'ADMIN')")
      .run(hashSenha('admin'));

    const insSetor = db.prepare('INSERT INTO setor (nome, sigla, ordem) VALUES (?, ?, ?)');
    const setores = [
      Number(insSetor.run('Vendas', 'V', 1).lastInsertRowid),
      Number(insSetor.run('Caixa', 'C', 2).lastInsertRowid),
    ];

    const insGuiche = db.prepare('INSERT INTO guiche (nome) VALUES (?)');
    const insGS = db.prepare('INSERT INTO guiche_setor (guiche_id, setor_id) VALUES (?, ?)');
    for (let i = 1; i <= 5; i++) {
      const gid = Number(insGuiche.run(`Guichê ${i}`).lastInsertRowid);
      for (const sid of setores) insGS.run(gid, sid);
    }
  });

  console.warn('[setup] Banco criado. Login inicial: admin / admin  (troque a senha no Admin!)');
}
