import { Router } from 'express';
import { autenticar, hashSenha } from '../auth.js';
import { lerConfig, transacao } from '../db.js';
import { ErroNegocio } from '../erros.js';
import { hojeLocal } from '../fila.js';
import { gerarTicketEscPos, enviarParaImpressora } from '../impressao.js';
import { booleano, dataISO, inteiro, texto } from '../validacao.js';

export function rotasAdmin({ db, notificar, whatsapp }) {
  const r = Router();
  r.use(autenticar(db, { perfis: ['ADMIN'] }));

  r.get('/eu', (req, res) => res.json({ usuario: req.usuario, whatsapp: whatsapp.ativo }));

  // ---------- Setores ----------
  function dadosSetor(b) {
    const sigla = texto(b.sigla, 'Sigla', { max: 3 }).toUpperCase();
    if (!/^[A-Z]{1,3}$/.test(sigla)) throw new ErroNegocio(400, 'Sigla deve ter de 1 a 3 letras (A-Z).');
    return [
      texto(b.nome, 'Nome', { max: 60 }),
      sigla,
      inteiro(b.ordem ?? 0, 'Ordem', { max: 999 }),
      inteiro(b.proporcao_pref, 'Proporção preferencial', { min: 1, max: 20, opcional: true }),
      inteiro(b.proporcao_geral, 'Proporção geral', { min: 1, max: 20, opcional: true }),
      booleano(b.ativo),
    ];
  }

  r.get('/setores', (req, res) => {
    res.json(db.prepare('SELECT * FROM setor ORDER BY ordem, nome').all());
  });

  r.post('/setores', (req, res) => {
    const info = db.prepare(`INSERT INTO setor (nome, sigla, ordem, proporcao_pref, proporcao_geral, ativo)
                             VALUES (?, ?, ?, ?, ?, ?)`).run(...dadosSetor(req.body ?? {}));
    notificar.config();
    notificar.fila();
    res.status(201).json(db.prepare('SELECT * FROM setor WHERE id = ?').get(info.lastInsertRowid));
  });

  r.put('/setores/:id', (req, res) => {
    const id = inteiro(req.params.id, 'id', { min: 1 });
    const info = db.prepare(`UPDATE setor SET nome = ?, sigla = ?, ordem = ?, proporcao_pref = ?, proporcao_geral = ?, ativo = ?
                              WHERE id = ?`).run(...dadosSetor(req.body ?? {}), id);
    if (!info.changes) throw new ErroNegocio(404, 'Setor não encontrado');
    notificar.config();
    notificar.fila();
    res.json(db.prepare('SELECT * FROM setor WHERE id = ?').get(id));
  });

  // ---------- Guichês ----------
  function listarGuiches() {
    return db.prepare(`
      SELECT g.*, (SELECT json_group_array(setor_id) FROM guiche_setor WHERE guiche_id = g.id) AS setores
        FROM guiche g ORDER BY g.nome`).all().map((g) => ({ ...g, setorIds: JSON.parse(g.setores) }));
  }

  function salvarGuiche(id, b) {
    const nome = texto(b.nome, 'Nome', { max: 40 });
    const ativo = booleano(b.ativo);
    const setorIds = Array.isArray(b.setorIds) ? b.setorIds.map((s) => inteiro(s, 'Setor', { min: 1 })) : [];
    return transacao(db, () => {
      if (id) {
        const info = db.prepare('UPDATE guiche SET nome = ?, ativo = ? WHERE id = ?').run(nome, ativo, id);
        if (!info.changes) throw new ErroNegocio(404, 'Guichê não encontrado');
      } else {
        id = Number(db.prepare('INSERT INTO guiche (nome, ativo) VALUES (?, ?)').run(nome, ativo).lastInsertRowid);
      }
      db.prepare('DELETE FROM guiche_setor WHERE guiche_id = ?').run(id);
      const ins = db.prepare('INSERT INTO guiche_setor (guiche_id, setor_id) VALUES (?, ?)');
      for (const sid of new Set(setorIds)) ins.run(id, sid);
      return id;
    });
  }

  r.get('/guiches', (req, res) => res.json(listarGuiches()));

  r.post('/guiches', (req, res) => {
    const id = salvarGuiche(null, req.body ?? {});
    notificar.fila();
    res.status(201).json(listarGuiches().find((g) => g.id === id));
  });

  r.put('/guiches/:id', (req, res) => {
    const id = salvarGuiche(inteiro(req.params.id, 'id', { min: 1 }), req.body ?? {});
    notificar.fila();
    res.json(listarGuiches().find((g) => g.id === id));
  });

  // ---------- Usuários ----------
  const COLS_USUARIO = 'id, nome, login, perfil, ativo';

  function validarPerfil(p) {
    if (!['ADMIN', 'ATENDENTE'].includes(p)) throw new ErroNegocio(400, 'Perfil inválido');
    return p;
  }

  r.get('/usuarios', (req, res) => {
    res.json(db.prepare(`SELECT ${COLS_USUARIO} FROM usuario ORDER BY nome`).all());
  });

  r.post('/usuarios', (req, res) => {
    const b = req.body ?? {};
    const info = db.prepare('INSERT INTO usuario (nome, login, senha_hash, perfil, ativo) VALUES (?, ?, ?, ?, ?)').run(
      texto(b.nome, 'Nome', { max: 80 }),
      texto(b.login, 'Login', { min: 3, max: 40 }),
      hashSenha(texto(b.senha, 'Senha', { min: 4, max: 200 })),
      validarPerfil(b.perfil),
      booleano(b.ativo),
    );
    res.status(201).json(db.prepare(`SELECT ${COLS_USUARIO} FROM usuario WHERE id = ?`).get(info.lastInsertRowid));
  });

  r.put('/usuarios/:id', (req, res) => {
    const id = inteiro(req.params.id, 'id', { min: 1 });
    const b = req.body ?? {};
    const perfil = validarPerfil(b.perfil);
    const ativo = booleano(b.ativo);
    if (id === req.usuario.id && (perfil !== 'ADMIN' || !ativo)) {
      throw new ErroNegocio(400, 'Você não pode remover o próprio acesso de administrador.');
    }
    const novaSenha = texto(b.senha, 'Senha', { min: 4, max: 200, opcional: true });
    const info = db.prepare('UPDATE usuario SET nome = ?, login = ?, perfil = ?, ativo = ? WHERE id = ?')
      .run(texto(b.nome, 'Nome', { max: 80 }), texto(b.login, 'Login', { min: 3, max: 40 }), perfil, ativo, id);
    if (!info.changes) throw new ErroNegocio(404, 'Usuário não encontrado');
    if (novaSenha) db.prepare('UPDATE usuario SET senha_hash = ? WHERE id = ?').run(hashSenha(novaSenha), id);
    if (!ativo || novaSenha) db.prepare('DELETE FROM sessao WHERE usuario_id = ? AND token <> ?').run(id, req.token);
    res.json(db.prepare(`SELECT ${COLS_USUARIO} FROM usuario WHERE id = ?`).get(id));
  });

  // ---------- Configurações ----------
  const VALIDADORES = {
    empresa_nome: (v) => texto(v, 'Nome da empresa', { max: 80 }),
    prefixo_senha: (v) => {
      const p = texto(v, 'Prefixo da senha', { max: 4 }).toUpperCase();
      if (!/^[A-Z]{1,4}$/.test(p)) throw new ErroNegocio(400, 'Prefixo da senha deve ter de 1 a 4 letras (A-Z).');
      return p;
    },
    proporcao_pref: (v) => String(inteiro(v, 'Proporção preferencial', { min: 1, max: 20 })),
    proporcao_geral: (v) => String(inteiro(v, 'Proporção geral', { min: 1, max: 20 })),
    impressao_modo: (v) => {
      if (!['navegador', 'rede', 'nenhuma'].includes(v)) throw new ErroNegocio(400, 'Modo de impressão inválido');
      return v;
    },
    impressora_host: (v) => texto(v, 'Endereço da impressora', { max: 100, opcional: true }) ?? '',
    impressora_porta: (v) => String(inteiro(v, 'Porta da impressora', { min: 1, max: 65535 })),
    url_publica: (v) => {
      const u = texto(v, 'URL pública', { max: 200, opcional: true }) ?? '';
      if (u && !/^https?:\/\/\S+$/.test(u)) throw new ErroNegocio(400, 'URL pública deve começar com http:// ou https://');
      return u;
    },
    mensagem_ticket: (v) => texto(v, 'Mensagem do ticket', { max: 120, opcional: true }) ?? '',
  };

  r.get('/config', (req, res) => res.json(lerConfig(db)));

  r.put('/config', (req, res) => {
    const b = req.body ?? {};
    const valores = Object.entries(VALIDADORES).filter(([k]) => k in b).map(([k, fn]) => [k, fn(b[k])]);
    transacao(db, () => {
      const up = db.prepare('INSERT INTO config (chave, valor) VALUES (?, ?) ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor');
      for (const [k, v] of valores) up.run(k, v);
    });
    notificar.config();
    res.json(lerConfig(db));
  });

  r.post('/impressora/teste', async (req, res) => {
    const cfg = lerConfig(db);
    try {
      await enviarParaImpressora(
        { host: cfg.impressora_host, porta: cfg.impressora_porta },
        gerarTicketEscPos({
          empresa: cfg.empresa_nome, codigo: 'TESTE', setor: 'Impressora', tipo: 'GERAL',
          data: new Date().toLocaleString('pt-BR'), mensagem: 'Impressao de teste OK', url: null,
        }),
      );
    } catch (e) {
      throw new ErroNegocio(502, `Falha na impressora: ${e.message}`);
    }
    res.json({ ok: true });
  });

  // ---------- Relatório ----------
  r.get('/relatorio', (req, res) => {
    const de = req.query.de ? dataISO(req.query.de, 'Data inicial') : hojeLocal();
    const ate = req.query.ate ? dataISO(req.query.ate, 'Data final') : de;

    const porSetor = db.prepare(`
      SELECT st.nome AS setor, s.tipo,
             COUNT(*) AS total,
             SUM(s.status = 'FINALIZADA') AS atendidas,
             SUM(s.status = 'AUSENTE')    AS ausentes,
             SUM(s.status IN ('AGUARDANDO', 'CHAMADA')) AS em_aberto,
             SUM(s.status = 'EXPIRADA')   AS expiradas,
             AVG(CASE WHEN s.chamada_em IS NOT NULL THEN s.chamada_em - s.criada_em END) AS espera_media_ms,
             MAX(CASE WHEN s.chamada_em IS NOT NULL THEN s.chamada_em - s.criada_em END) AS espera_max_ms,
             AVG(CASE WHEN s.status = 'FINALIZADA' THEN s.finalizada_em - s.chamada_em END) AS atendimento_medio_ms
        FROM senha s JOIN setor st ON st.id = s.setor_id
       WHERE s.data BETWEEN ? AND ?
       GROUP BY st.id, s.tipo
       ORDER BY st.ordem, st.nome, s.tipo`).all(de, ate);

    const porAtendente = db.prepare(`
      SELECT u.nome AS atendente, COUNT(*) AS atendidas,
             AVG(s.finalizada_em - s.chamada_em) AS atendimento_medio_ms
        FROM senha s JOIN usuario u ON u.id = s.usuario_id
       WHERE s.data BETWEEN ? AND ? AND s.status = 'FINALIZADA'
       GROUP BY u.id ORDER BY atendidas DESC`).all(de, ate);

    const porHora = db.prepare(`
      SELECT CAST(strftime('%H', s.criada_em / 1000, 'unixepoch', 'localtime') AS INTEGER) AS hora, COUNT(*) AS emitidas
        FROM senha s WHERE s.data BETWEEN ? AND ?
       GROUP BY hora ORDER BY hora`).all(de, ate);

    res.json({ de, ate, porSetor, porAtendente, porHora });
  });

  return r;
}
