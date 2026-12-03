import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

const DURACAO_SESSAO_MS = 12 * 60 * 60 * 1000;

export function hashSenha(senha) {
  const sal = randomBytes(16).toString('hex');
  const hash = scryptSync(senha, sal, 64).toString('hex');
  return `scrypt:${sal}:${hash}`;
}

export function verificarSenha(senha, armazenado) {
  const [alg, sal, hash] = String(armazenado).split(':');
  if (alg !== 'scrypt' || !sal || !hash) return false;
  const esperado = Buffer.from(hash, 'hex');
  const calculado = scryptSync(senha, sal, esperado.length);
  return timingSafeEqual(esperado, calculado);
}

export function criarSessao(db, usuarioId, guicheId = null) {
  const token = randomBytes(32).toString('hex');
  db.prepare('DELETE FROM sessao WHERE expira_em < ?').run(Date.now());
  db.prepare('INSERT INTO sessao (token, usuario_id, guiche_id, expira_em) VALUES (?, ?, ?, ?)')
    .run(token, usuarioId, guicheId, Date.now() + DURACAO_SESSAO_MS);
  return token;
}

export function encerrarSessao(db, token) {
  db.prepare('DELETE FROM sessao WHERE token = ?').run(token);
}

/**
 * Middleware de autenticação por token Bearer.
 * perfis: lista de perfis permitidos (ex.: ['ADMIN']).
 * exigeGuiche: a sessão precisa estar vinculada a um guichê.
 */
export function autenticar(db, { perfis, exigeGuiche = false } = {}) {
  const consulta = db.prepare(`
    SELECT s.token, s.guiche_id, u.id, u.nome, u.login, u.perfil
      FROM sessao s JOIN usuario u ON u.id = s.usuario_id
     WHERE s.token = ? AND s.expira_em > ? AND u.ativo = 1`);

  return (req, res, next) => {
    const cab = req.get('authorization') || '';
    const token = cab.startsWith('Bearer ') ? cab.slice(7) : null;
    const s = token ? consulta.get(token, Date.now()) : undefined;
    if (!s) return res.status(401).json({ erro: 'Sessão inválida ou expirada. Faça login novamente.' });
    if (perfis && !perfis.includes(s.perfil)) return res.status(403).json({ erro: 'Acesso não permitido para este perfil.' });
    if (exigeGuiche && !s.guiche_id) return res.status(403).json({ erro: 'Faça login selecionando um guichê.' });
    req.token = token;
    req.usuario = { id: s.id, nome: s.nome, login: s.login, perfil: s.perfil };
    req.guicheId = s.guiche_id;
    next();
  };
}
