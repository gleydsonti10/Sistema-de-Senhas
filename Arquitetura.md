# Arquitetura: Lerote Senhas

## Visão geral

```
 TOTEM (/totem)        GUICHÊ (/guiche)       PAINEL (/painel)      CELULAR (/acompanhar)
 cliente tira senha    atendente chama        TV de chamadas        QR code do ticket
        │ HTTP                │ HTTP                ▲ WebSocket            │ HTTP + WebSocket
        ▼                     ▼                     │                      ▼
 ┌──────────────────────────────────────────────────────────────────────────────┐
 │  SERVIDOR Node.js: Express (API REST) + Socket.IO (tempo real)               │
 │  src/fila.js → emissão, numeração diária, intercalação, chamada              │
 │  src/impressao.js → ESC/POS para impressora térmica de rede (opcional)       │
 │  src/whatsapp.js → WhatsApp Business Cloud API (opcional)                    │
 └───────────────────────────────┬──────────────────────────────────────────────┘
                                 ▼
                       SQLite (data/senhas.db)            ADMIN (/admin)
```

Tudo roda em **um servidor na rede local**. Totem, TV e guichês são apenas navegadores
apontando para ele, sem nada instalado nos equipamentos.

## Decisões

| Tema | Decisão | Motivo |
|---|---|---|
| Linguagem | Node.js (≥ 22.13) | Pedido do projeto |
| Banco | SQLite nativo do Node (`node:sqlite`) | Zero instalação. Escritas em transação garantem que 2 guichês nunca chamam a mesma senha. Dá para trocar por PostgreSQL ao ter várias filiais. |
| Tempo real | Socket.IO | Painel, guichês e celular atualizam na hora |
| Frontend | HTML + JS puro, servido pelo próprio servidor | Sem build. Roda em qualquer navegador de totem ou TV. |
| Senha | `LE` + número, ex.: `LE001`, `LE002` (prefixo configurável no Admin) | Sequência única no dia para todos os setores e tipos, reinicia todo dia. Setor e tipo aparecem escritos no ticket e no painel. |

## Regra da fila (intercalação)

- Configurável em **Admin > Configurações**: "X preferenciais a cada Y gerais" (padrão 1 a cada 2).
- Cada setor pode ter a própria proporção. Em branco, usa a regra geral.
- Só vale quando há senhas dos dois tipos aguardando. Se uma fila está vazia, chama a outra.
- No início do dia (sem histórico), a preferencial é chamada primeiro.
- O guichê atende um ou mais setores. Entre setores, vence a senha que está esperando há mais tempo.
- O atendente também pode chamar uma senha específica da lista.

## Ciclo de vida da senha

```
AGUARDANDO ──chamar──▶ CHAMADA ──finalizar──▶ FINALIZADA
                          │  ▲
                          │  └─ rechamar (repete no painel)
                          └──── não compareceu ──▶ AUSENTE
(senhas abertas de dias anteriores → EXPIRADA)
```

## Impressão

- **navegador** (padrão): o totem imprime a própria página, em layout de 80 mm. Abra o Chrome com
  `--kiosk --kiosk-printing` para imprimir sem diálogo na impressora padrão do Windows.
- **rede**: o servidor envia ESC/POS direto para o IP da impressora térmica (porta 9100), com QR code nativo.
- **nenhuma**: só mostra na tela.

## QR code e WhatsApp

1. O ticket traz um QR code com o link `/acompanhar?t=<token>`. O token é aleatório e não dá para adivinhar.
2. No celular, o cliente vê a posição e o status ao vivo e é avisado quando a senha é chamada.
3. Se o WhatsApp estiver configurado, o cliente informa o número nessa página e recebe a senha e o
   aviso de chamada no WhatsApp. Assim o totem continua com apenas 2 toques.

Requisitos do WhatsApp: conta no **WhatsApp Business Platform (Meta)** e dois *templates* aprovados
(veja `.env.example`). O celular precisa alcançar a **URL pública**, seja pelo Wi-Fi da empresa ou por
um domínio exposto na internet.

## Modelo de dados

`setor`, `guiche`, `guiche_setor` (N:N), `usuario` (ADMIN/ATENDENTE), `sessao`,
`contador` (numeração diária), `senha`, `config`. Veja `src/db.js`.

## Evolução prevista

- Várias filiais: tabela `unidade` e PostgreSQL.
- Senha agendada / prioridade 80+ (Lei 13.466/2017) como terceiro tipo.
- Limpeza automática de telefones após X dias (LGPD).
