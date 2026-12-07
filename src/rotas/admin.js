import { Router } from 'express';
import { autenticar, hashSenha } from '../auth.js';
import { lerConfig, transacao } from '../db.js';
import { ErroNegocio } from '../erros.js';
import { gerarTicketEscPos, enviarParaImpressora } from '../impressao.js';
import { gerarRelatorio, listarSenhas } from '../relatorio.js';
import { reimprimirSenha } from '../reimpressao.js';
import { urlBase } from './publicas.js';
import { booleano, inteiro, texto } from '../validacao.js';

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

  /** Setores com as etapas (setor combinado: etapaIds = setores que ele junta). */
  function listarSetores() {
    return db.prepare(`
      SELECT st.*, (SELECT json_group_array(etapa_id) FROM setor_etapa WHERE setor_id = st.id) AS etapas
        FROM setor st ORDER BY st.ordem, st.nome`).all().map(({ etapas, ...s }) => ({ ...s, etapaIds: JSON.parse(etapas) }));
  }

  function salvarEtapas(id, b) {
    const etapaIds = [...new Set(Array.isArray(b.etapaIds) ? b.etapaIds.map((s) => inteiro(s, 'Setor', { min: 1 })) : [])];
    if (etapaIds.includes(id)) throw new ErroNegocio(400, 'Um setor combinado não pode incluir ele mesmo.');
    if (etapaIds.length === 1) throw new ErroNegocio(400, 'Um setor combinado precisa juntar pelo menos dois setores.');
    for (const e of etapaIds) {
      if (!db.prepare('SELECT 1 FROM setor WHERE id = ?').get(e)) throw new ErroNegocio(400, 'Setor da etapa não encontrado.');
      if (db.prepare('SELECT 1 FROM setor_etapa WHERE setor_id = ?').get(e)) {
        throw new ErroNegocio(400, 'Um setor combinado não pode juntar outro setor combinado.');
      }
    }
    if (etapaIds.length && db.prepare('SELECT 1 FROM setor_etapa WHERE etapa_id = ?').get(id)) {
      throw new ErroNegocio(400, 'Este setor já faz parte de um setor combinado; não pode virar combinado.');
    }
    db.prepare('DELETE FROM setor_etapa WHERE setor_id = ?').run(id);
    const ins = db.prepare('INSERT INTO setor_etapa (setor_id, etapa_id) VALUES (?, ?)');
    for (const e of etapaIds) ins.run(id, e);
  }

  r.get('/setores', (req, res) => res.json(listarSetores()));

  r.post('/setores', (req, res) => {
    const id = transacao(db, () => {
      const info = db.prepare(`INSERT INTO setor (nome, sigla, ordem, proporcao_pref, proporcao_geral, ativo)
                               VALUES (?, ?, ?, ?, ?, ?)`).run(...dadosSetor(req.body ?? {}));
      salvarEtapas(Number(info.lastInsertRowid), req.body ?? {});
      return Number(info.lastInsertRowid);
    });
    notificar.config();
    notificar.fila();
    res.status(201).json(listarSetores().find((s) => s.id === id));
  });

  r.put('/setores/:id', (req, res) => {
    const id = inteiro(req.params.id, 'id', { min: 1 });
    transacao(db, () => {
      const info = db.prepare(`UPDATE setor SET nome = ?, sigla = ?, ordem = ?, proporcao_pref = ?, proporcao_geral = ?, ativo = ?
                                WHERE id = ?`).run(...dadosSetor(req.body ?? {}), id);
      if (!info.changes) throw new ErroNegocio(404, 'Setor não encontrado');
      salvarEtapas(id, req.body ?? {});
    });
    notificar.config();
    notificar.fila();
    res.json(listarSetores().find((s) => s.id === id));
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
  function validarPerfil(p) {
    if (!['ADMIN', 'ATENDENTE'].includes(p)) throw new ErroNegocio(400, 'Perfil inválido');
    return p;
  }

  /** Usuários com os setores que podem chamar (setorIds vazio = todos). */
  function listarUsuarios() {
    return db.prepare(`
      SELECT u.id, u.nome, u.login, u.perfil, u.ativo,
             (SELECT json_group_array(setor_id) FROM usuario_setor WHERE usuario_id = u.id) AS setores
        FROM usuario u ORDER BY u.nome`).all().map(({ setores, ...u }) => ({ ...u, setorIds: JSON.parse(setores) }));
  }

  function salvarSetoresDoUsuario(id, b) {
    const setorIds = Array.isArray(b.setorIds) ? b.setorIds.map((s) => inteiro(s, 'Setor', { min: 1 })) : [];
    db.prepare('DELETE FROM usuario_setor WHERE usuario_id = ?').run(id);
    const ins = db.prepare('INSERT INTO usuario_setor (usuario_id, setor_id) VALUES (?, ?)');
    for (const sid of new Set(setorIds)) ins.run(id, sid);
  }

  r.get('/usuarios', (req, res) => res.json(listarUsuarios()));

  r.post('/usuarios', (req, res) => {
    const b = req.body ?? {};
    const id = transacao(db, () => {
      const info = db.prepare('INSERT INTO usuario (nome, login, senha_hash, perfil, ativo) VALUES (?, ?, ?, ?, ?)').run(
        texto(b.nome, 'Nome', { max: 80 }),
        texto(b.login, 'Login', { min: 3, max: 40 }),
        hashSenha(texto(b.senha, 'Senha', { min: 4, max: 200 })),
        validarPerfil(b.perfil),
        booleano(b.ativo),
      );
      salvarSetoresDoUsuario(Number(info.lastInsertRowid), b);
      return Number(info.lastInsertRowid);
    });
    res.status(201).json(listarUsuarios().find((u) => u.id === id));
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
    transacao(db, () => {
      const info = db.prepare('UPDATE usuario SET nome = ?, login = ?, perfil = ?, ativo = ? WHERE id = ?')
        .run(texto(b.nome, 'Nome', { max: 80 }), texto(b.login, 'Login', { min: 3, max: 40 }), perfil, ativo, id);
      if (!info.changes) throw new ErroNegocio(404, 'Usuário não encontrado');
      if (novaSenha) db.prepare('UPDATE usuario SET senha_hash = ? WHERE id = ?').run(hashSenha(novaSenha), id);
      if (!ativo || novaSenha) db.prepare('DELETE FROM sessao WHERE usuario_id = ? AND token <> ?').run(id, req.token);
      salvarSetoresDoUsuario(id, b);
    });
    notificar.fila(); // guichês abertos atualizam a fila do atendente
    res.json(listarUsuarios().find((u) => u.id === id));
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
  r.get('/relatorio', (req, res) => res.json(gerarRelatorio(db, req.query)));
  r.get('/relatorio/senhas', (req, res) => res.json(listarSenhas(db, req.query)));
  r.post('/senhas/:id/reimprimir', async (req, res) => {
    const senhaId = inteiro(req.params.id, 'Senha', { min: 1 });
    const senha = await reimprimirSenha(db, { senhaId, base: urlBase(req, lerConfig(db)) });
    res.json({ ok: true, codigo: senha.codigo });
  });

  return r;
}
