import { $, $$, api, esc, toast, lerForm, ligarAlterarSenha } from './common.js';
import { iniciarRelatorio, abrirRelatorio } from './relatorio.js';

const CHAVE = 'senhas.admin.token';
let token = localStorage.getItem(CHAVE);
let setores = [];
let guiches = [];
let usuarios = [];
let eu = null;

const req = async (caminho, opts = {}) => {
  try {
    return await api(caminho, { ...opts, token });
  } catch (e) {
    if (e.status === 401) sairLocal();
    throw e;
  }
};
const statusTag = (ativo) => (ativo ? '<span class="tag ativo">Ativo</span>' : '<span class="tag inativo">Inativo</span>');

// ---------- Login ----------
function sairLocal() {
  token = null;
  localStorage.removeItem(CHAVE);
  $('#tela-admin').classList.add('oculto');
  $('#tela-login').classList.remove('oculto');
}

$('#form-login').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  try {
    const r = await api('/auth/login', { metodo: 'POST', corpo: lerForm(ev.target) });
    if (r.usuario.perfil !== 'ADMIN') throw new Error('Este usuário não é administrador.');
    token = r.token;
    localStorage.setItem(CHAVE, token);
    ev.target.reset();
    iniciar();
  } catch (e) {
    toast(e.message, true);
  }
});

$('#sair').addEventListener('click', async () => {
  await api('/auth/logout', { metodo: 'POST', token }).catch(() => {});
  sairLocal();
});
ligarAlterarSenha($('#alterar-senha'), () => token);

// ---------- Abas ----------
$$('.abas button').forEach((b) => b.addEventListener('click', () => {
  $$('.abas button').forEach((x) => x.classList.toggle('ativa', x === b));
  $$('.admin-conteudo > section').forEach((s) => s.classList.toggle('oculto', s.id !== `aba-${b.dataset.aba}`));
  if (b.dataset.aba === 'relatorio') abrirRelatorio({ setores, guiches, usuarios });
}));

/** Liga um formulário de cadastro (novo/editar) à API. */
function ligarForm(form, { recurso, titulo, montar, aposSalvar, aoLimpar }) {
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const dados = montar(lerForm(form));
    const id = form.elements.id.value;
    try {
      await req(id ? `/admin/${recurso}/${id}` : `/admin/${recurso}`, { metodo: id ? 'PUT' : 'POST', corpo: dados });
      toast('Salvo!');
      form.reset();
      await aposSalvar();
    } catch (e) {
      toast(e.message, true);
    }
  });
  form.addEventListener('reset', () => {
    form.elements.id.value = '';
    $('[data-titulo]', form).textContent = `Novo ${titulo}`;
    setTimeout(() => aoLimpar?.());
  });
}

function editar(form, titulo, valores) {
  for (const [k, v] of Object.entries(valores)) {
    const el = form.elements[k];
    if (!el || el instanceof RadioNodeList) continue;
    if (el.type === 'checkbox') el.checked = Boolean(v);
    else el.value = v ?? '';
  }
  $('[data-titulo]', form).textContent = `Editar ${titulo}`;
  form.scrollIntoView({ behavior: 'smooth' });
}

// ---------- Setores ----------
async function carregarSetores() {
  setores = await req('/admin/setores');
  $('#tab-setores').innerHTML = `
    <tr><th>Sigla</th><th>Nome</th><th>Ordem</th><th>Regra</th><th>Status</th><th></th></tr>
    ${setores.map((s) => `<tr>
      <td><b>${esc(s.sigla)}</b></td>
      <td>${esc(s.nome)}${s.etapaIds.length ? `<br><span class="ajuda">Atendido em: ${esc(s.etapaIds.map(nomeDoSetor).join(' + '))}</span>` : ''}</td>
      <td>${s.ordem}</td>
      <td>${s.proporcao_pref ? `${s.proporcao_pref}P : ${s.proporcao_geral ?? '-'}G` : '<span class="muted">padrão</span>'}</td>
      <td>${statusTag(s.ativo)}</td>
      <td><button class="pequeno secundario" data-editar="${s.id}">Editar</button></td></tr>`).join('')}`;
  renderSetoresDoGuiche([]);
  renderSetoresDoUsuario([]);
  renderEtapasDoSetor(null, []);
}

const nomeDoSetor = (id) => setores.find((s) => s.id === id)?.nome ?? '?';

/** Caixas do setor combinado: só setores comuns (não combinados), sem o próprio setor. */
function renderEtapasDoSetor(proprioId, marcados) {
  $('#setor-etapas').innerHTML = setores.filter((s) => s.id !== proprioId && s.etapaIds.length === 0).map((s) => `
    <label class="check"><input type="checkbox" name="etapaIds" data-lista="1" value="${s.id}"
      ${marcados.includes(s.id) ? 'checked' : ''}> ${esc(s.nome)} ${s.ativo ? '' : '<span class="tag inativo">inativo</span>'}</label>`).join('');
}

ligarForm($('#form-setor'), {
  recurso: 'setores',
  titulo: 'setor',
  montar: (d) => ({ ...d, sigla: d.sigla.toUpperCase(), etapaIds: d.etapaIds ?? [] }),
  aposSalvar: async () => { await carregarSetores(); await carregarGuiches(); await carregarUsuarios(); },
  aoLimpar: () => renderEtapasDoSetor(null, []),
});
$('#tab-setores').addEventListener('click', (ev) => {
  const id = Number(ev.target.dataset.editar);
  if (!id) return;
  const s = setores.find((x) => x.id === id);
  editar($('#form-setor'), 'setor', s);
  renderEtapasDoSetor(s.id, s.etapaIds);
});

// ---------- Guichês ----------
function renderSetoresDoGuiche(marcados) {
  $('#guiche-setores').innerHTML = setores.map((s) => `
    <label class="check"><input type="checkbox" name="setorIds" data-lista="1" value="${s.id}"
      ${marcados.includes(s.id) ? 'checked' : ''}> ${esc(s.nome)} ${s.ativo ? '' : '<span class="tag inativo">inativo</span>'}</label>`).join('');
}

async function carregarGuiches() {
  guiches = await req('/admin/guiches');
  const nomeSetor = (id) => setores.find((s) => s.id === id)?.nome ?? '?';
  $('#tab-guiches').innerHTML = `
    <tr><th>Nome</th><th>Setores</th><th>Status</th><th></th></tr>
    ${guiches.map((g) => `<tr>
      <td><b>${esc(g.nome)}</b></td>
      <td>${g.setorIds.length ? esc(g.setorIds.map(nomeSetor).join(', ')) : '<span class="muted">nenhum</span>'}</td>
      <td>${statusTag(g.ativo)}</td>
      <td><button class="pequeno secundario" data-editar="${g.id}">Editar</button></td></tr>`).join('')}`;
}

ligarForm($('#form-guiche'), {
  recurso: 'guiches',
  titulo: 'guichê',
  montar: (d) => ({ ...d, setorIds: d.setorIds ?? [] }),
  aposSalvar: carregarGuiches,
  aoLimpar: () => renderSetoresDoGuiche([]),
});
$('#tab-guiches').addEventListener('click', (ev) => {
  const id = Number(ev.target.dataset.editar);
  if (!id) return;
  const g = guiches.find((x) => x.id === id);
  editar($('#form-guiche'), 'guichê', g);
  renderSetoresDoGuiche(g.setorIds);
});

// ---------- Usuários ----------
function renderSetoresDoUsuario(marcados) {
  $('#usuario-setores').innerHTML = setores.map((s) => `
    <label class="check"><input type="checkbox" name="setorIds" data-lista="1" value="${s.id}"
      ${marcados.includes(s.id) ? 'checked' : ''}> ${esc(s.nome)} ${s.ativo ? '' : '<span class="tag inativo">inativo</span>'}</label>`).join('');
}

async function carregarUsuarios() {
  usuarios = await req('/admin/usuarios');
  const nomeSetor = (id) => setores.find((s) => s.id === id)?.nome ?? '?';
  $('#tab-usuarios').innerHTML = `
    <tr><th>Nome</th><th>Login</th><th>Perfil</th><th>Setores</th><th>Status</th><th></th></tr>
    ${usuarios.map((u) => `<tr>
      <td>${esc(u.nome)}</td><td>${esc(u.login)}</td>
      <td>${u.perfil === 'ADMIN' ? 'Administrador' : 'Atendente'}</td>
      <td>${u.setorIds.length ? esc(u.setorIds.map(nomeSetor).join(', ')) : '<span class="muted">Todos</span>'}</td>
      <td>${statusTag(u.ativo)}</td>
      <td><button class="pequeno secundario" data-editar="${u.id}">Editar</button></td></tr>`).join('')}`;
}

ligarForm($('#form-usuario'), {
  recurso: 'usuarios',
  titulo: 'usuário',
  montar: (d) => ({ ...d, setorIds: d.setorIds ?? [] }),
  aposSalvar: carregarUsuarios,
  aoLimpar: () => { $('#ajuda-senha').textContent = 'Mínimo 4 caracteres.'; renderSetoresDoUsuario([]); },
});
$('#tab-usuarios').addEventListener('click', (ev) => {
  const id = Number(ev.target.dataset.editar);
  if (!id) return;
  const u = usuarios.find((x) => x.id === id);
  editar($('#form-usuario'), 'usuário', { ...u, senha: '' });
  renderSetoresDoUsuario(u.setorIds);
  $('#ajuda-senha').textContent = 'Deixe em branco para manter a senha atual.';
});

// ---------- Configurações ----------
function textoRegra() {
  const f = $('#form-config').elements;
  $('#ajuda-regra').textContent =
    `Com senhas dos dois tipos aguardando, o sistema chama ${f.proporcao_pref.value || '?'} preferencial(is) ` +
    `a cada ${f.proporcao_geral.value || '?'} geral(is). Se uma fila estiver vazia, chama a outra.`;
}

async function carregarConfig() {
  const cfg = await req('/admin/config');
  const f = $('#form-config');
  for (const [k, v] of Object.entries(cfg)) if (f.elements[k]) f.elements[k].value = v;
  textoRegra();
  $('#status-whatsapp').innerHTML = eu.whatsapp
    ? 'WhatsApp: <span class="tag ativo">configurado</span>'
    : 'WhatsApp: <span class="tag inativo">desativado</span> — configure as variáveis WHATSAPP_* no arquivo .env do servidor.';
}

$('#form-config').addEventListener('input', textoRegra);
$('#form-config').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  try {
    await req('/admin/config', { metodo: 'PUT', corpo: lerForm(ev.target) });
    toast('Configurações salvas!');
    await carregarConfig();
  } catch (e) {
    toast(e.message, true);
  }
});
$('#testar-impressora').addEventListener('click', async () => {
  try {
    await req('/admin/impressora/teste', { metodo: 'POST' });
    const modo = $('#form-config').elements.impressao_modo;
    if (modo.value !== 'rede') {
      // O teste sempre usa a impressora de rede; o totem só usa se o modo for "rede".
      modo.value = 'rede';
      toast('Teste OK! Modo alterado para "Impressora térmica de rede". Clique em "Salvar configurações" para o totem imprimir.', true);
    } else {
      toast('Teste enviado para a impressora.');
    }
  } catch (e) {
    toast(e.message, true);
  }
});

// ---------- Relatório (ver relatorio.js) ----------
iniciarRelatorio(req);

// ---------- Início ----------
async function iniciar() {
  if (!token) return sairLocal();
  try {
    eu = await req('/admin/eu');
  } catch (e) {
    if (e.status === 403) { toast('Este usuário não é administrador.', true); sairLocal(); }
    return;
  }
  $('#tela-login').classList.add('oculto');
  $('#tela-admin').classList.remove('oculto');
  $('#usuario-nome').textContent = eu.usuario.nome;
  try {
    await carregarSetores();
    await Promise.all([carregarGuiches(), carregarUsuarios(), carregarConfig()]);
  } catch (e) {
    toast(e.message, true);
  }
}

iniciar();
