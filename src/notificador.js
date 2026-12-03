import { resumoFila, visaoPainel, visaoPublica } from './fila.js';

/** Centraliza os eventos em tempo real (Socket.IO) e os avisos por WhatsApp. */
export function criarNotificador({ io, db, whatsapp }) {
  const n = {
    fila() {
      io.emit('fila', resumoFila(db));
    },
    config() {
      io.emit('config');
    },
    senha(senha) {
      io.to(`senha:${senha.token_publico}`).emit('senha', visaoPublica(db, senha));
    },
    chamada(senha) {
      io.emit('chamada', visaoPainel(senha));
      n.senha(senha);
      n.fila();
      if (senha.telefone && whatsapp.ativo) {
        whatsapp.enviarChamada(senha).catch((e) => console.error('[whatsapp] chamada:', e.message));
      }
    },
  };
  return n;
}
