// Configuração do PM2 para manter o Lerote Senhas rodando em segundo plano.
// Uso: pm2 start ecosystem.config.cjs
module.exports = {
  apps: [
    {
      name: 'lerote-senhas',
      script: 'src/server.js',
      cwd: __dirname,
      node_args: '--env-file-if-exists=.env',
      autorestart: true,
      max_restarts: 10,
      restart_delay: 3000,
      time: true,
    },
  ],
};
