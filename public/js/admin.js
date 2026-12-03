import { $, $$, api, esc, toast, fmtDuracao, tipoTag, lerForm } from './common.js';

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
const hoje = () => new Date().toLocaleDateString('sv-SE');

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

// ---------- Abas ----------
$$('.abas button').forEach((b) => b.addEventListener('click', () => {
  $$('.abas button').forEach((x) => x.classList.toggle('ativa', x === b));
  $$('.admin-conteudo > section').forEach((s) => s.classList.toggle('oculto', s.id !== `aba-${b.dataset.aba}`));
  if (b.dataset.aba === 'relatorio') $('#form-relatorio').requestSubmit();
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
      <td><b>${esc(s.sigla)}</b></td><td>${esc(s.nome)}</td><td>${s.ordem}</td>
      <td>${s.proporcao_pref ? `${s.proporcao_pref}P : ${s.proporcao_geral ?? '-'}G` : '<span class="muted">padrão</span>'}</td>
      <td>${statusTag(s.ativo)}</td>
      <td><button class="pequeno secundario" data-editar="${s.id}">Editar</button></td></tr>`).join('')}`;
  renderSetoresDoGuiche([]);
}

ligarForm($('#form-setor'), {
  recurso: 'setores',
  titulo: 'setor',
  montar: (d) => ({ ...d, sigla: d.sigla.toUpperCase() }),
  aposSalvar: async () => { await carregarSetores(); await carregarGuiches(); },
});
$('#tab-setores').addEventListener('click', (ev) => {
  const id = Number(ev.target.dataset.editar);
  if (id) editar($('#form-setor'), 'setor', setores.find((s) => s.id === id));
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
async function carregarUsuarios() {
  usuarios = await req('/admin/usuarios');
  $('#tab-usuarios').innerHTML = `
    <tr><th>Nome</th><th>Login</th><th>Perfil</th><th>Status</th><th></th></tr>
    ${usuarios.map((u) => `<tr>
      <td>${esc(u.nome)}</td><td>${esc(u.login)}</td>
      <td>${u.perfil === 'ADMIN' ? 'Administrador' : 'Atendente'}</td><td>${statusTag(u.ativo)}</td>
      <td><button class="pequeno secundario" data-editar="${u.id}">Editar</button></td></tr>`).join('')}`;
}

ligarForm($('#form-usuario'), {
  recurso: 'usuarios',
  titulo: 'usuário',
  montar: (d) => d,
  aposSalvar: carregarUsuarios,
  aoLimpar: () => { $('#ajuda-senha').textContent = 'Mínimo 4 caracteres.'; },
});
$('#tab-usuarios').addEventListener('click', (ev) => {
  const id = Number(ev.target.dataset.editar);
  if (!id) return;
  editar($('#form-usuario'), 'usuário', { ...usuarios.find((u) => u.id === id), senha: '' });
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

// ---------- Relatório ----------
$('#form-relatorio').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const { de, ate } = lerForm(ev.target);
  try {
    const r = await req(`/admin/relatorio?de=${de}&ate=${ate}`);
    $('#tab-rel-setor').innerHTML = `
      <tr><th>Setor</th><th>Tipo</th><th class="num">Emitidas</th><th class="num">Atendidas</th><th class="num">Ausentes</th>
          <th class="num">Em aberto</th><th class="num">Espera média</th><th class="num">Espera máx.</th><th class="num">Atendimento médio</th></tr>
      ${r.porSetor.map((l) => `<tr><td>${esc(l.setor)}</td><td>${tipoTag(l.tipo)}</td>
        <td class="num">${l.total}</td><td class="num">${l.atendidas}</td><td class="num">${l.ausentes}</td>
        <td class="num">${l.em_aberto}</td><td class="num">${fmtDuracao(l.espera_media_ms)}</td>
        <td class="num">${fmtDuracao(l.espera_max_ms)}</td><td class="num">${fmtDuracao(l.atendimento_medio_ms)}</td></tr>`).join('')
        || '<tr><td colspan="9" class="muted">Sem dados no período.</td></tr>'}`;
    $('#tab-rel-atendente').innerHTML = `
      <tr><th>Atendente</th><th class="num">Atendidas</th><th class="num">Tempo médio</th></tr>
      ${r.porAtendente.map((l) => `<tr><td>${esc(l.atendente)}</td><td class="num">${l.atendidas}</td>
        <td class="num">${fmtDuracao(l.atendimento_medio_ms)}</td></tr>`).join('')
        || '<tr><td colspan="3" class="muted">Sem dados.</td></tr>'}`;
    $('#tab-rel-hora').innerHTML = `
      <tr><th>Hora</th><th class="num">Emitidas</th></tr>
      ${r.porHora.map((l) => `<tr><td>${String(l.hora).padStart(2, '0')}h</td><td class="num">${l.emitidas}</td></tr>`).join('')
        || '<tr><td colspan="2" class="muted">Sem dados.</td></tr>'}`;
  } catch (e) {
    toast(e.message, true);
  }
});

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
  $('#form-relatorio').elements.de.value = hoje();
  $('#form-relatorio').elements.ate.value = hoje();
  try {
    await carregarSetores();
    await Promise.all([carregarGuiches(), carregarUsuarios(), carregarConfig()]);
  } catch (e) {
    toast(e.message, true);
  }
}

iniciar();
