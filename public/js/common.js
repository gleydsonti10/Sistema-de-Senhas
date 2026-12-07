export const $ = (sel, el = document) => el.querySelector(sel);
export const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];

export function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

/** Chamada à API. Lança Error com a mensagem do servidor em caso de falha. */
export async function api(caminho, { metodo = 'GET', corpo, token } = {}) {
  const headers = {};
  if (corpo !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const r = await fetch(`/api${caminho}`, {
    method: metodo,
    headers,
    body: corpo !== undefined ? JSON.stringify(corpo) : undefined,
  });
  const dados = r.status === 204 ? null : await r.json().catch(() => null);
  if (!r.ok) {
    const e = new Error(dados?.erro || `Erro ${r.status}`);
    e.status = r.status;
    throw e;
  }
  return dados;
}

let toastTimer;
export function toast(msg, erro = false) {
  let el = $('#toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast';
    document.body.append(el);
  }
  el.textContent = msg;
  el.className = erro ? 'erro' : '';
  el.classList.remove('oculto');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('oculto'), erro ? 5000 : 2500);
}

export function fmtDuracao(ms) {
  if (ms == null) return '—';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}min ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}min`;
}

export const fmtHora = (ms) => (ms ? new Date(ms).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '—');

export const tipoTag = (tipo) =>
  tipo === 'PREF' ? '<span class="tag pref">Preferencial</span>' : '<span class="tag geral">Geral</span>';

/** Socket.IO (script /socket.io/socket.io.js precisa estar carregado na página). */
export function conectarSocket() {
  // eslint-disable-next-line no-undef
  return io({ transports: ['websocket', 'polling'] });
}

/**
 * Botão "Alterar senha" do usuário logado: abre uma janela pedindo a senha atual e a nova.
 * obterToken: função que devolve o token da sessão atual.
 */
export function ligarAlterarSenha(botao, obterToken) {
  const dlg = document.createElement('dialog');
  dlg.className = 'janela';
  dlg.innerHTML = `
    <form method="dialog" class="cartao login">
      <h2>Alterar minha senha</h2>
      <p class="muted login-sub">Depois de alterar, as suas sessões abertas em outros computadores são encerradas.</p>
      <label>Senha atual <input name="senha_atual" type="password" autocomplete="current-password" required></label>
      <label>Nova senha <input name="nova_senha" type="password" autocomplete="new-password" minlength="4" maxlength="200" required>
        <span class="ajuda">Mínimo 4 caracteres.</span></label>
      <label>Repita a nova senha <input name="confirmar" type="password" autocomplete="new-password" required></label>
      <p class="erro-form oculto" role="alert"></p>
      <div class="form-acoes">
        <button type="submit" value="salvar">Salvar</button>
        <button type="button" class="secundario" data-cancelar>Cancelar</button>
      </div>
    </form>`;
  document.body.append(dlg);
  const form = $('form', dlg);
  const erro = $('.erro-form', dlg);
  const mostrarErro = (msg) => { erro.textContent = msg; erro.classList.toggle('oculto', !msg); };
  const fechar = () => { form.reset(); mostrarErro(''); dlg.close(); };

  botao.addEventListener('click', () => { form.reset(); mostrarErro(''); dlg.showModal(); form.elements.senha_atual.focus(); });
  $('[data-cancelar]', dlg).addEventListener('click', fechar);
  dlg.addEventListener('click', (ev) => { if (ev.target === dlg) fechar(); }); // clique fora fecha

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const { senha_atual, nova_senha, confirmar } = lerForm(form);
    if (nova_senha !== confirmar) {
      mostrarErro('A confirmação não confere com a nova senha.');
      form.elements.confirmar.focus();
      return;
    }
    const enviar = $('button[type=submit]', form);
    enviar.disabled = true;
    mostrarErro('');
    try {
      await api('/auth/senha', { metodo: 'POST', corpo: { senha_atual, nova_senha }, token: obterToken() });
      fechar();
      toast('Senha alterada com sucesso!');
    } catch (e) {
      mostrarErro(e.message);
    } finally {
      enviar.disabled = false;
    }
  });
}

/** Lê os campos de um <form> como objeto (checkbox -> boolean). */
export function lerForm(form) {
  const o = {};
  for (const el of form.elements) {
    if (!el.name) continue;
    if (el.type === 'checkbox') {
      if (el.dataset.lista) (o[el.name] ??= []).push(...(el.checked ? [Number(el.value)] : []));
      else o[el.name] = el.checked;
    } else {
      o[el.name] = el.value;
    }
  }
  return o;
}
