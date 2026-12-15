/*
 * Copyright QAPAQ. SPDX-License-Identifier: Apache-2.0
 */

/**
 * Tema del login QAPAQ SecOps: negro #080808, tinta #f4f4f5, ámbar #c49a5a como único acento
 * y tipografía del sistema (docs/brand/qapaq-visual-identity.md). Recupera el panel de marca del
 * login original: luz ámbar, la Q de vidrio (máscara `qapaq_q_mask.png`) y la analista QAPAQ
 * (`qapaq_analyst.webp`) apoyada abajo a la derecha. `__UI__` se sustituye por la ruta pública
 * de los activos de marca.
 */
export const LOGIN_THEME = `:root{
  --qapaq-black:#080808;
  --qapaq-surface:#0d0d0f;
  --qapaq-raised:#131315;
  --qapaq-line:#29292d;
  --qapaq-line-strong:#49494e;
  --qapaq-ink:#f4f4f5;
  --qapaq-ink-soft:#b0b0b5;
  --qapaq-ink-muted:#8f8f95;
  --qapaq-amber:#c49a5a;
  --qapaq-amber-light:#e0bd80;
  --qapaq-danger:#ff5f57;
  --font-sans:'Segoe UI',Inter,ui-sans-serif,system-ui,sans-serif;
  --ease-out:cubic-bezier(0.16,1,0.3,1);
  color-scheme:dark;
}
*{box-sizing:border-box}
html,body{min-height:100%;margin:0}
body{overflow-x:hidden;background:var(--qapaq-black);color:var(--qapaq-ink);font-family:var(--font-sans);font-size:15px;line-height:1.5;-webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility}
h1,h2,p{margin:0}
a{color:inherit}
img,svg{display:block;max-width:100%}
::selection{color:var(--qapaq-black);background:var(--qapaq-ink)}
.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}

.login-shell{position:relative;display:grid;min-height:100svh;grid-template-columns:minmax(0,1fr) minmax(0,.96fr);overflow:hidden;background:var(--qapaq-black)}

/* --- Columna del formulario: centrada, solo lo esencial --- */
.login-side{position:relative;z-index:1;display:flex;min-width:0;flex-direction:column;align-items:center;justify-content:center;padding:72px 24px 88px}
.login-core{display:flex;width:min(100%,392px);flex-direction:column;align-items:center;text-align:center;animation:login-enter 900ms var(--ease-out) 180ms both}
.login-mark{display:none;width:44px;height:44px;margin-bottom:28px}
.login-core h1{color:#f5f5f5;font-size:clamp(26px,2.2vw,34px);font-weight:480;letter-spacing:-.035em;line-height:1.25;text-wrap:balance}
.login-subtitle{margin-top:10px;color:var(--qapaq-ink-soft);font-size:15px;letter-spacing:.01em}

.login-form{display:grid;width:100%;gap:12px;margin-top:44px}
.field input{width:100%;height:52px;padding:0 22px;border:1px solid var(--qapaq-line-strong);border-radius:999px;background:#0b0b0c;color:var(--qapaq-ink);font:inherit;font-size:15px;transition:border-color 160ms ease,box-shadow 160ms ease,background-color 160ms ease}
.field input::placeholder{color:#7a7a80}
.field input:hover{border-color:#6f6f75}
.field input:focus-visible{outline:none;border-color:var(--qapaq-amber);background:var(--qapaq-raised);box-shadow:0 0 0 4px rgb(196 154 90 / 18%)}
.password-field{position:relative}
.password-field input{padding-right:56px}
.password-toggle{position:absolute;top:50%;right:8px;display:grid;width:38px;height:38px;place-items:center;padding:0;border:0;border-radius:999px;background:transparent;color:var(--qapaq-ink-muted);cursor:pointer;transform:translateY(-50%);transition:color 140ms ease,background-color 140ms ease}
.password-toggle:hover{background:var(--qapaq-raised);color:var(--qapaq-ink)}
.password-toggle:focus-visible{outline:2px solid var(--qapaq-ink);outline-offset:1px}
.password-toggle svg{width:19px;height:19px}

.btn{display:flex;width:100%;min-height:52px;align-items:center;justify-content:center;gap:12px;padding:12px 20px;border:1px solid transparent;border-radius:999px;font:inherit;font-size:15px;font-weight:600;line-height:1.4;text-decoration:none;cursor:pointer;transition:transform 160ms ease,background-color 160ms ease,border-color 160ms ease,box-shadow 160ms ease,opacity 160ms ease}
.btn:focus-visible{outline:2px solid var(--qapaq-ink);outline-offset:3px}
.btn[aria-disabled="true"],.btn:disabled{cursor:progress;opacity:.72;pointer-events:none}
.btn-primary{margin-top:6px;background:var(--qapaq-ink);color:var(--qapaq-black)}
.btn-primary:hover{background:#fff;box-shadow:0 10px 30px -12px rgb(224 189 128 / 55%);transform:translateY(-1px)}
.btn-primary:active{transform:translateY(0)}
.btn-entra{border-color:var(--qapaq-line-strong);background:#09090a;color:#f3f3f4;font-weight:550}
.btn-entra:hover{border-color:#929297;background:var(--qapaq-raised);transform:translateY(-1px)}
.microsoft-mark{width:18px;height:18px;flex:0 0 auto}

.login-divider{display:flex;width:100%;align-items:center;gap:14px;margin:26px 0;color:var(--qapaq-ink-muted);font-size:12px;letter-spacing:.12em}
.login-divider::before,.login-divider::after{height:1px;flex:1;background:linear-gradient(90deg,transparent,var(--qapaq-line) 30%,var(--qapaq-line) 70%,transparent);content:''}
.login-only-entra{width:100%;margin-top:48px}

.auth-message{min-height:20px;margin-top:16px;color:#9d9da2;font-size:13px}
.auth-message-error{padding:10px 14px;border:1px solid rgb(255 95 87 / 40%);border-radius:14px;background:rgb(255 95 87 / 9%);color:#f4a6a6;font-weight:600}

.auth-footer{position:absolute;right:0;bottom:22px;left:0;color:#5f5f65;font-size:11px;text-align:center;animation:login-enter 720ms var(--ease-out) 280ms both}

/* --- Panel de marca (login original): luz ámbar, Q de vidrio y la analista --- */
.brand-panel{position:relative;min-height:100svh;overflow:hidden;background:#000}
.brand-panel::before{position:absolute;z-index:12;inset:0 auto 0 0;width:1px;background:linear-gradient(transparent,rgb(255 255 255 / 7%) 18%,rgb(255 255 255 / 7%) 82%,transparent);content:''}
.brand-panel::after{position:absolute;z-index:11;inset:-8% -18%;background:linear-gradient(90deg,transparent 0%,rgb(151 111 63 / 6%) 38%,rgb(221 191 149 / 17%) 68%,rgb(255 255 255 / 38%) 100%);filter:blur(22px);mix-blend-mode:screen;opacity:0;pointer-events:none;content:'';animation:login-light-flash 1650ms var(--ease-out) 100ms both}
.hero-light-amber{position:absolute;inset:0;z-index:0;pointer-events:none;filter:blur(56px);background:radial-gradient(ellipse 92% 92% at 100% 45%,#bd8d4c 0%,#a8742f 22%,#7a5528 43%,#3a2815 64%,transparent 83%);animation:login-amber-arrival 1650ms var(--ease-out) both}
.hero-light-core{position:absolute;inset:0;z-index:0;pointer-events:none;filter:blur(30px) brightness(1.25);background:radial-gradient(ellipse 42% 82% at 100% 45%,#f4f4f4 0%,#d9d9d9 19%,#b9a47f 48%,transparent 100%);animation:login-core-arrival 1500ms var(--ease-out) 80ms both}
.hero-fade{position:absolute;inset:0;z-index:10;pointer-events:none;opacity:.8;background:linear-gradient(to bottom,#000,transparent,#000)}
.hero-grain{position:absolute;inset:0;z-index:20;pointer-events:none;mix-blend-mode:overlay;opacity:.07;background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='160' height='160'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.8' numOctaves='2' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E")}
.hero-analyst{position:absolute;right:2%;bottom:0;z-index:5;width:auto;height:min(82%,760px);max-width:70%;object-fit:contain;object-position:bottom;opacity:.92;pointer-events:none;-webkit-mask-image:linear-gradient(90deg,transparent 0%,#000 25%,#000 92%,transparent 100%);mask-image:linear-gradient(90deg,transparent 0%,#000 25%,#000 92%,transparent 100%)}
.login-glass-mark{position:absolute;top:50%;left:-18%;z-index:10;width:auto;height:88%;max-width:none;pointer-events:none;transform:translateY(-50%);filter:drop-shadow(0 5px 14px rgb(0 0 0 / 62%)) drop-shadow(0 0 1px rgb(255 255 255 / 20%));animation:login-mark-relight 1700ms var(--ease-out) 100ms both,login-mark-breathe 6s ease-in-out 2.2s infinite}
.hero-hair{z-index:6;filter:url(#qapaq-hair-wind);-webkit-mask-image:url(__UI__/qapaq_analyst_hair_mask.png),linear-gradient(90deg,transparent 0%,#000 25%,#000 92%,transparent 100%);mask-image:url(__UI__/qapaq_analyst_hair_mask.png),linear-gradient(90deg,transparent 0%,#000 25%,#000 92%,transparent 100%);-webkit-mask-size:contain,100% 100%;mask-size:contain,100% 100%;-webkit-mask-position:bottom,center;mask-position:bottom,center;-webkit-mask-repeat:no-repeat;mask-repeat:no-repeat;-webkit-mask-composite:source-in;mask-composite:intersect}
.hero-defs{position:absolute;width:0;height:0;overflow:hidden}
@keyframes login-mark-breathe{0%,100%{filter:drop-shadow(0 5px 14px rgb(0 0 0 / 62%)) drop-shadow(0 0 1px rgb(255 255 255 / 20%)) brightness(.9)}50%{filter:drop-shadow(0 5px 14px rgb(0 0 0 / 62%)) drop-shadow(0 0 12px rgb(255 229 190 / 22%)) brightness(1.15)}}

@keyframes login-enter{0%{filter:blur(6px);opacity:0;transform:translateY(12px)}72%,100%{filter:blur(0);opacity:1;transform:translateY(0)}}
@keyframes login-light-flash{0%,100%{opacity:0;transform:translateX(18%)}18%{opacity:.9}54%{opacity:.36;transform:translateX(-5%)}}
@keyframes login-amber-arrival{0%{filter:blur(56px) brightness(.58);opacity:.42}48%{filter:blur(56px) brightness(1.12);opacity:1}100%{filter:blur(56px) brightness(1);opacity:1}}
@keyframes login-core-arrival{0%{filter:blur(30px) brightness(.6);opacity:.36}42%{filter:blur(30px) brightness(1.45);opacity:1}100%{filter:blur(30px) brightness(1.25);opacity:1}}
@keyframes login-mark-relight{0%,100%{filter:drop-shadow(0 5px 14px rgb(0 0 0 / 62%)) drop-shadow(0 0 1px rgb(255 255 255 / 20%)) brightness(.85)}45%{filter:drop-shadow(0 5px 14px rgb(0 0 0 / 62%)) drop-shadow(0 0 14px rgb(255 229 190 / 26%)) brightness(1.22)}}

@media (max-height:700px) and (min-width:901px){
  .login-form{margin-top:30px}
  .login-divider{margin:18px 0}
}
/* Tablet y celular: una columna; el ámbar queda como un resplandor detrás del formulario. */
@media (max-width:900px){
  .login-shell{grid-template-columns:minmax(0,1fr)}
  .brand-panel{display:none}
  .login-shell::before{position:absolute;inset:-20% -40% auto auto;width:90vw;height:70vh;background:radial-gradient(ellipse at 70% 30%,rgb(189 141 76 / 30%),rgb(122 85 40 / 12%) 45%,transparent 70%);filter:blur(40px);pointer-events:none;content:''}
  .login-mark{display:block}
  .login-side{padding:64px 20px 80px}
}
.qapaqLoginSplash{position:fixed;inset:0;z-index:100000;display:grid;place-items:center;background:var(--qapaq-black);pointer-events:none;animation:qapaqLoginSplashOut 1600ms ease-out forwards}
.qapaqLoginSplash img{width:min(28vh,180px);max-width:70vw;height:auto}
@keyframes qapaqLoginSplashOut{0%,75%{opacity:1;visibility:visible}100%{opacity:0;visibility:hidden}}
@media (prefers-reduced-motion:reduce){*,*::before,*::after{transition:none!important;animation:none!important}.brand-panel::after{opacity:0}.hero-hair{display:none}.qapaqLoginSplash{display:none}}
`;
