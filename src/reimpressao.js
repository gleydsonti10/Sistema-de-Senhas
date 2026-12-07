import { lerConfig } from './db.js';
import { ErroNegocio } from './erros.js';
import { etapasDoSetor, hojeLocal, obterSenha, visaoPublica } from './fila.js';
import { gerarTicketEscPos, enviarParaImpressora } from './impressao.js';

/**
 * Reimprime (2ª via) o ticket de uma senha de hoje que ainda está na fila ou em atendimento,
 * na impressora de rede do totem. setoresPermitidos: limita aos setores do guichê (null = qualquer).
 */
export async function reimprimirSenha(db, { senhaId, base, setoresPermitidos = null }) {
  const cfg = lerConfig(db);
  if (cfg.impressao_modo !== 'rede') {
    throw new ErroNegocio(400, 'A reimpressão usa a impressora de rede. Configure em Admin > Configurações > Impressão.');
  }
  const senha = obterSenha(db, senhaId);
  if (!senha || (setoresPermitidos && !etapasDoSetor(db, senha.setor_id).some((id) => setoresPermitidos.includes(id)))) {
    throw new ErroNegocio(404, 'Senha não encontrada.');
  }
  if (senha.data !== hojeLocal() || !['AGUARDANDO', 'CHAMADA'].includes(senha.status)) {
    throw new ErroNegocio(400, `A senha ${senha.codigo} não está mais na fila; não é possível reimprimir.`);
  }
  const bytes = gerarTicketEscPos({
    empresa: cfg.empresa_nome,
    codigo: senha.codigo,
    setor: senha.setor_nome,
    tipo: senha.tipo,
    data: new Date(senha.criada_em).toLocaleString('pt-BR'),
    mensagem: cfg.mensagem_ticket,
    espera: senha.status === 'AGUARDANDO' ? visaoPublica(db, senha).esperaMedia : null,
    url: `${base}/acompanhar?t=${senha.token_publico}`,
    segundaVia: true,
  });
  try {
    await enviarParaImpressora({ host: cfg.impressora_host, porta: cfg.impressora_porta }, bytes);
  } catch (e) {
    console.error('[impressao] reimpressão', senha.codigo, e.message);
    throw new ErroNegocio(502, 'A impressora não respondeu. Verifique se está ligada, com papel e conectada à rede.');
  }
  return senha;
}
