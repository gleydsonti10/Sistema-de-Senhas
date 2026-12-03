# Lerote Senhas

Sistema de senhas de atendimento **geral** e **preferencial** por setor, com totem (tablet),
guichês, painel de TV com chamada por voz, ticket impresso com QR code e aviso por WhatsApp.

Senhas no formato `LE001`, `LE002`… (numeração única do dia, reinicia todo dia).
Arquitetura e regras: [Arquitetura.md](Arquitetura.md).

## Instalação no servidor

Requer **Node.js 22.13 ou superior** (https://nodejs.org, versão LTS) e **Git**.

```bash
git clone <URL-DO-REPOSITORIO> lerote-senhas
cd lerote-senhas
npm ci                      # instala as dependências exatas do package-lock.json
copy .env.example .env      # Linux: cp .env.example .env
npm start
```

No `.env`, ajuste pelo menos a `PORT` (ex.: `PORT=3002`). O banco de dados é criado
automaticamente em `data/senhas.db` na primeira execução.

**Checklist do servidor**

1. **IP fixo** no servidor (totem, TV, guichês e o QR code apontam para ele).
2. **Liberar a porta no Firewall do Windows** (PowerShell como administrador):
   ```powershell
   New-NetFirewallRule -DisplayName "Lerote Senhas" -Direction Inbound -Protocol TCP -LocalPort 3002 -Action Allow
   ```
3. Acessar `http://IP-DO-SERVIDOR:3002/admin` → login `admin` / senha `admin` → **trocar a senha** em Usuários.
4. Em **Admin → Configurações**: nome da empresa, impressora de rede (modo "Impressora térmica de rede" + IP)
   e, se houver, a URL pública para o QR code.
5. **Backup:** copiar periodicamente a pasta `data/` (contém todo o histórico).

**Atualizar para uma nova versão**

```bash
git pull
npm ci
# reinicie o sistema
```

## Endereços

| Endereço | Uso |
|---|---|
| `/totem` | Totem de autoatendimento (tablet) |
| `/painel` | TV de chamadas, com aviso sonoro e voz |
| `/guiche` | Atendente (atalhos: F2 chama, F4 rechama, F8 finaliza) |
| `/admin` | Setores, guichês, usuários, regra da fila, impressão e relatórios |

## Equipamentos

- **Totem (tablet):** Android com o app *Fully Kiosk Browser* (ou iPad com Acesso Guiado)
  apontando para `http://IP-DO-SERVIDOR:3002/totem`. A impressão é feita pelo servidor,
  por isso a impressora deve estar no modo **"Impressora térmica de rede"**.
- **Impressora térmica:** com porta de rede e IP fixo (porta 9100). Teste em Admin → Configurações → "Imprimir teste".
- **TV do painel:** de preferência um mini PC ligado por HDMI, aberto com
  [scripts/abrir-painel.bat](scripts/abrir-painel.bat) (som e voz liberados automaticamente).
  Ajuste o `SERVIDOR=` dentro do arquivo.
- **Totem em PC com impressora USB** (alternativa): [scripts/abrir-totem.bat](scripts/abrir-totem.bat)
  com o modo de impressão "Pelo navegador do totem".

## Configuração (.env)

- `PORT`: porta do servidor (padrão 3000).
- `DB_ARQUIVO`: caminho do banco (padrão `data/senhas.db`).
- `URL_PUBLICA`: endereço que o celular do cliente abre pelo QR code (também configurável no Admin).
- `WHATSAPP_*`: credenciais da WhatsApp Business Cloud API. Em branco, o WhatsApp fica desativado.

## Desenvolvimento

```bash
npm run dev    # reinicia ao salvar
npm test       # testes da regra da fila
```

## Identidade visual

| Cor | Uso |
|---|---|
| `#00976C` verde da marca | Cabeçalhos, fundo do totem, destaques |
| `#F6CE0F` amarelo da marca | Preferencial, guichê no painel, detalhes |
| `#006B4D` verde escuro | Botões e textos sobre branco (contraste) |
| `#0A3B2C` verde profundo | Fundo do painel de TV |
| `#E3F4EE` / `#FFF6CF` | Tons claros para etiquetas e destaques |
| `#1C2A24` | Texto principal |

Fonte: Nunito (servida localmente). As cores ficam em variáveis no topo de `public/css/style.css`.
