import { ErroNegocio } from './erros.js';

/**
 * Envio pela WhatsApp Business Cloud API (Meta).
 * Mensagens iniciadas pela empresa exigem templates aprovados na Meta.
 * Sem WHATSAPP_TOKEN e WHATSAPP_PHONE_NUMBER_ID o recurso fica desativado.
 */

export function normalizarTelefone(entrada) {
  let d = String(entrada ?? '').replace(/\D/g, '');
  if (d.length === 10 || d.length === 11) d = '55' + d; // DDD + número, sem DDI
  if (!/^55\d{10,11}$/.test(d)) throw new ErroNegocio(400, 'Telefone inválido. Informe DDD + número.');
  return d;
}

export function criarWhatsApp(env = process.env) {
  const token = env.WHATSAPP_TOKEN;
  const phoneId = env.WHATSAPP_PHONE_NUMBER_ID;
  const versao = env.WHATSAPP_API_VERSION || 'v21.0';
  const idioma = env.WHATSAPP_TEMPLATE_LANG || 'pt_BR';
  const tplSenha = env.WHATSAPP_TEMPLATE_SENHA || 'senha_emitida';
  const tplChamada = env.WHATSAPP_TEMPLATE_CHAMADA || 'senha_chamada';
  const ativo = Boolean(token && phoneId);

  async function enviarTemplate(telefone, nome, parametros) {
    if (!ativo) throw new ErroNegocio(503, 'WhatsApp não configurado');
    const resp = await fetch(`https://graph.facebook.com/${versao}/${phoneId}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to: telefone,
        type: 'template',
        template: {
          name: nome,
          language: { code: idioma },
          components: [{ type: 'body', parameters: parametros.map((text) => ({ type: 'text', text: String(text) })) }],
        },
      }),
    });
    if (!resp.ok) {
      const corpo = await resp.text();
      throw new Error(`WhatsApp API ${resp.status}: ${corpo.slice(0, 300)}`);
    }
  }

  return {
    ativo,
    enviarSenha: (senha, link) => enviarTemplate(senha.telefone, tplSenha, [senha.codigo, senha.setor_nome, link]),
    enviarChamada: (senha) => enviarTemplate(senha.telefone, tplChamada, [senha.codigo, senha.guiche_nome]),
  };
}
