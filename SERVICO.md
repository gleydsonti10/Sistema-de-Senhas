# Lerote Senhas — Como ligar e desligar o serviço

O sistema roda em segundo plano pelo **PM2**, um programa que o mantém no ar, reinicia o sistema se ele travar e o inicia junto com o Windows.

- Endereço no próprio computador: **http://localhost:3001**
- Endereço para outros aparelhos da rede: **http://IP-DO-COMPUTADOR:3001**. O IP aparece no log ao iniciar; veja [Ver os logs](#ver-os-logs).

Todos os comandos abaixo podem ser digitados em qualquer terminal (PowerShell, Prompt de Comando ou Git Bash) e em qualquer pasta, salvo quando indicado.

---

## Ver se está rodando

```
pm2 status
```

Na coluna **status**:
- `online`: o sistema está rodando.
- `stopped`: o sistema está parado.
- `errored`: o sistema caiu e não conseguiu voltar. Veja [Ver os logs](#ver-os-logs).

---

## Desligar

### Desligar por enquanto
O sistema volta sozinho quando o Windows reiniciar ou o usuário fizer login de novo.

```
pm2 stop lerote-senhas
```

### Desligar e manter desligado
O sistema continua parado mesmo depois de reiniciar o computador.

```
pm2 stop lerote-senhas
pm2 save
```

---

## Ligar

### Ligar o sistema que está parado
```
pm2 start lerote-senhas
pm2 save
```

O `pm2 save` faz o sistema voltar a iniciar junto com o Windows.

### Reiniciar
Use depois de alterar o arquivo `.env` ou atualizar o código.

```
pm2 restart lerote-senhas
```

---

## Ver os logs

```
pm2 logs lerote-senhas
```

Para sair da tela de logs, aperte `Ctrl + C`. Isso **não** desliga o sistema.

Os arquivos de log ficam em `C:\Users\usuario\.pm2\logs\`.

---

## Remover o serviço por completo

Remove o sistema do PM2. Os arquivos do projeto e o banco de senhas (pasta `data/`) **não** são apagados.

```
pm2 delete lerote-senhas
pm2 save
```

Se também não quiser mais que o PM2 inicie com o Windows, rode:

```
pm2-startup uninstall
```

> Atenção: esse comando desativa a inicialização automática de **todos** os sistemas gerenciados pelo PM2 neste computador, não só deste.

### Reinstalar o serviço depois de removido
Rode dentro da pasta do projeto:

```
cd F:\Sistema_Senhas\lerote-senhas
pm2 start ecosystem.config.cjs
pm2 save
pm2-startup install
```

---

## Observações

- **Inicialização com o Windows:** o sistema sobe quando o usuário **usuario** faz login, e não no instante em que o computador liga. Se o PC reiniciar e ficar parado na tela de login, o sistema fica fora do ar até alguém entrar.
- **Porta:** o sistema usa a porta **3001**, definida no arquivo `.env` (`PORT=3001`). A porta 3000 está ocupada por outro projeto neste computador. Se mudar a porta, rode `pm2 restart lerote-senhas`.
- **Login inicial do Admin:** `admin` / `admin`. Troque essa senha no primeiro acesso.
