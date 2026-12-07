import { Router } from 'express';
import QRCode from 'qrcode';
import { lerConfig } from '../db.js';
import { autenticar, criarSessao, encerrarSessao, hashSenha, verificarSenha } from '../auth.js';
import { emitirSenha, obterSenhaPorToken, ultimasChamadas, visaoPublica } from '../fila.js';
import { gerarTicketEscPos, enviarParaImpressora } from '../impressao.js';
import { normalizarTelefone } from '../whatsapp.js';
import { ErroNegocio } from '../erros.js';
import { inteiro, texto } from '../validacao.js';

export function urlBase(req, cfg) {
  const base = cfg.url_publica || process.env.URL_PUBLICA || `${req.protocol}://${req.get('host')}`;
  return base.replace(/\/+$/, '');
}

export function rotasPublicas({ db, notificar, whatsapp }) {
  const r = Router();

  // ---------- Totem ----------
  r.get('/totem/setores', (req, res) => {
    const cfg = lerConfig(db);
    const setores = db.prepare('SELECT id, nome, sigla FROM setor WHERE ativo = 1 ORDER BY ordem, nome').all();
    res.json({
      empresa: cfg.empresa_nome,
      mensagem: cfg.mensagem_ticket,
      impressaoModo: cfg.impressao_modo,
      whatsapp: whatsapp.ativo,
      setores,
    });
  });

  r.post('/totem/senhas', async (req, res) => {
    const setorId = inteiro(req.body?.setorId, 'Setor', { min: 1 });
    const senha = emitirSenha(db, { setorId, tipo: req.body?.tipo });
    const cfg = lerConfig(db);
    const url = `${urlBase(req, cfg)}/acompanhar?t=${senha.token_publico}`;
    const qr = await QRCode.toDataURL(url, { margin: 1, width: 260 });

    const publica = visaoPublica(db, senha);
    const impressao = { modo: cfg.impressao_modo, impresso: false, erro: null };
    if (cfg.impressao_modo === 'rede') {
      try {
        const bytes = gerarTicketEscPos({
          empresa: cfg.empresa_nome,
          codigo: senha.codigo,
          setor: senha.setor_nome,
          tipo: senha.tipo,
          data: new Date(senha.criada_em).toLocaleString('pt-BR'),
          mensagem: cfg.mensagem_ticket,
          espera: publica.esperaMedia,
          url,
        });
        await enviarParaImpressora({ host: cfg.impressora_host, porta: cfg.impressora_porta }, bytes);
        impressao.impresso = true;
      } catch (e) {
        impressao.erro = e.message;
        console.error('[impressao]', e.message);
      }
    }

    notificar.fila();
    res.status(201).json({ senha: publica, url, qr, impressao });
  });

  // ---------- Painel ----------
  r.get('/painel', (req, res) => {
    res.json({ empresa: lerConfig(db).empresa_nome, ultimas: ultimasChamadas(db, 7) });
  });

  // ---------- Acompanhamento pelo celular (QR code) ----------
  function senhaDoToken(token) {
    const s = obterSenhaPorToken(db, String(token));
    if (!s) throw new ErroNegocio(404, 'Senha não encontrada');
    return s;
  }

  r.get('/acompanhar/:token', (req, res) => {
    const s = senhaDoToken(req.params.token);
    res.json({ empresa: lerConfig(db).empresa_nome, whatsappDisponivel: whatsapp.ativo, senha: visaoPublica(db, s) });
  });

  r.post('/acompanhar/:token/whatsapp', async (req, res) => {
    if (!whatsapp.ativo) throw new ErroNegocio(503, 'Envio por WhatsApp não está disponível.');
    const s = senhaDoToken(req.params.token);
    if (!['AGUARDANDO', 'CHAMADA'].includes(s.status)) throw new ErroNegocio(409, 'Esta senha já foi encerrada.');
    const telefone = normalizarTelefone(req.body?.telefone);
    db.prepare('UPDATE senha SET telefone = ? WHERE id = ?').run(telefone, s.id);
    const atual = senhaDoToken(req.params.token);

    const link = `${urlBase(req, lerConfig(db))}/acompanhar?t=${atual.token_publico}`;
    try {
      await whatsapp.enviarSenha(atual, link);
      if (atual.status === 'CHAMADA') await whatsapp.enviarChamada(atual);
    } catch (e) {
      console.error('[whatsapp] senha:', e.message);
      throw new ErroNegocio(502, 'Não foi possível enviar a mensagem no WhatsApp. Tente novamente.');
    }
    notificar.senha(atual);
    res.json({ ok: true, senha: visaoPublica(db, atual) });
  });

  // ---------- Autenticação ----------
  r.get('/guiches', (req, res) => {
    res.json(db.prepare('SELECT id, nome FROM guiche WHERE ativo = 1 ORDER BY nome').all());
  });

  r.post('/auth/login', (req, res) => {
    const login = texto(req.body?.login, 'Login');
    const senha = texto(req.body?.senha, 'Senha', { max: 200 });
    const guicheId = inteiro(req.body?.guicheId, 'Guichê', { min: 1, opcional: true });

    const u = db.prepare('SELECT * FROM usuario WHERE login = ? AND ativo = 1').get(login);
    if (!u || !verificarSenha(senha, u.senha_hash)) throw new ErroNegocio(401, 'Login ou senha incorretos.');
    if (guicheId && !db.prepare('SELECT 1 FROM guiche WHERE id = ? AND ativo = 1').get(guicheId)) {
      throw new ErroNegocio(400, 'Guichê inválido ou inativo.');
    }
    const token = criarSessao(db, u.id, guicheId);
    res.json({ token, usuario: { id: u.id, nome: u.nome, login: u.login, perfil: u.perfil }, guicheId });
  });

  r.post('/auth/logout', autenticar(db), (req, res) => {
    encerrarSessao(db, req.token);
    res.status(204).end();
  });

  // O próprio usuário logado troca a sua senha (qualquer perfil).
  r.post('/auth/senha', autenticar(db), (req, res) => {
    const atual = texto(req.body?.senha_atual, 'Senha atual', { max: 200 });
    const nova = texto(req.body?.nova_senha, 'Nova senha', { min: 4, max: 200 });
    const u = db.prepare('SELECT senha_hash FROM usuario WHERE id = ?').get(req.usuario.id);
    if (!u || !verificarSenha(atual, u.senha_hash)) throw new ErroNegocio(400, 'A senha atual está incorreta.');
    if (atual === nova) throw new ErroNegocio(400, 'A nova senha deve ser diferente da atual.');
    db.prepare('UPDATE usuario SET senha_hash = ? WHERE id = ?').run(hashSenha(nova), req.usuario.id);
    // Desconecta as outras sessões deste usuário (outros computadores); mantém a atual.
    db.prepare('DELETE FROM sessao WHERE usuario_id = ? AND token <> ?').run(req.usuario.id, req.token);
    res.json({ ok: true });
  });

  return r;
}
