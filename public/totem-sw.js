// Service worker do totem (escopo /totem). Não guarda nada em cache: só trata a abertura
// da página. Se o servidor estiver fora do ar ou o Wi-Fi cair, mostra "Reconectando…"
// e tenta de novo sozinho, em vez da página de erro do navegador.
const PAGINA_OFFLINE = `<!DOCTYPE html>
<html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Reconectando…</title>
<style>
  html, body { height: 100%; margin: 0; }
  body { display: grid; place-items: center; text-align: center; color: #fff; user-select: none;
         font: 700 clamp(1.2rem, 3vw, 2rem)/1.4 system-ui, "Segoe UI", Roboto, sans-serif;
         background: linear-gradient(160deg, #00976C, #006B4D); }
  .roda { width: 64px; height: 64px; margin: 0 auto 24px; border-radius: 50%;
          border: 7px solid rgba(255,255,255,.25); border-top-color: #F6CE0F; animation: g 1s linear infinite; }
  small { display: block; font-weight: 500; opacity: .8; font-size: .65em; margin-top: .4em; }
  @keyframes g { to { transform: rotate(360deg); } }
</style></head>
<body><div><div class="roda"></div>Reconectando ao sistema de senhas…<small>Aguarde um instante.</small></div>
<script>setTimeout(() => location.reload(), 5000);</script></body></html>`;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (ev) => ev.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (ev) => {
  if (ev.request.mode !== 'navigate') return; // API, CSS, socket etc. seguem direto para a rede
  ev.respondWith(
    fetch(ev.request).catch(() => new Response(PAGINA_OFFLINE, {
      status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
    })),
  );
});
