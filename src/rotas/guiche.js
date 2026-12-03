import { Router } from 'express';
import { autenticar } from '../auth.js';
import { chamar, encerrar, filaDoGuiche, rechamar, senhaAtualDoGuiche, visaoPainel } from '../fila.js';
import { inteiro } from '../validacao.js';

export function rotasGuiche({ db, notificar }) {
  const r = Router();
  r.use(autenticar(db, { perfis: ['ATENDENTE', 'ADMIN'], exigeGuiche: true }));

  function estado(req) {
    const guiche = db.prepare('SELECT id, nome, ativo FROM guiche WHERE id = ?').get(req.guicheId);
    const atual = senhaAtualDoGuiche(db, req.guicheId);
    const fila = filaDoGuiche(db, req.guicheId);
    return {
      usuario: req.usuario,
      guiche,
      atual: atual ? { ...visaoPainel(atual), chamadaEm: atual.chamada_em, criadaEm: atual.criada_em } : null,
      setores: fila.setores.map((s) => ({ id: s.id, nome: s.nome })),
      aguardando: fila.aguardando,
      proximaId: fila.proximaId,
    };
  }

  r.get('/estado', (req, res) => res.json(estado(req)));

  r.post('/chamar', (req, res) => {
    const senhaId = inteiro(req.body?.senhaId, 'Senha', { min: 1, opcional: true });
    const senha = chamar(db, { guicheId: req.guicheId, usuarioId: req.usuario.id, senhaId });
    notificar.chamada(senha);
    res.json(estado(req));
  });

  r.post('/rechamar', (req, res) => {
    const senha = rechamar(db, { guicheId: req.guicheId });
    notificar.chamada(senha);
    res.json(estado(req));
  });

  r.post('/finalizar', (req, res) => {
    notificar.senha(encerrar(db, { guicheId: req.guicheId, status: 'FINALIZADA' }));
    notificar.fila();
    res.json(estado(req));
  });

  r.post('/ausente', (req, res) => {
    notificar.senha(encerrar(db, { guicheId: req.guicheId, status: 'AUSENTE' }));
    notificar.fila();
    res.json(estado(req));
  });

  return r;
}
