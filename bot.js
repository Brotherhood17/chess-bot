// language: JavaScript, file: bot.js, target: chess.com (MAIN world content script)
// Reads the live position from chess.com's board game object (DOM fallback),
// searches with the bundled engine, and plays through the same API the UI uses.
(function () {
  'use strict';
  if (window.__vantaAutopilot) return;
  window.__vantaAutopilot = true;

  const E = globalThis.VantaChess;
  if (!E) { console.warn('[autopilot] engine missing'); return; }
  const { Position, Searcher, moveToUci, sqName } = E;

  // ---------------------------------------------------------------- config
  const CFG_KEY = 'vantaAutopilot.cfg.v1';
  const DEFAULTS = {
    enabled: true,
    movetime: 700,
    humanize: true,
    minDelay: 250,
    maxDelay: 2400,
    variety: true,
    book: true,
    autoRematch: true,
    declineDraws: true,
    showPanel: true,
  };
  let cfg = Object.assign({}, DEFAULTS);
  try { Object.assign(cfg, JSON.parse(localStorage.getItem(CFG_KEY) || '{}')); } catch (_) {}
  function saveCfg() { try { localStorage.setItem(CFG_KEY, JSON.stringify(cfg)); } catch (_) {} }

  const searcher = new Searcher();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const now = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());

  // ---------------------------------------------------------------- book
  // Tiny opening book keyed by "placement side". Keeps first moves fast and varied.
  const BOOK = {
    'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w': ['e2e4', 'd2d4', 'g1f3', 'c2c4'],
    'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b': ['c7c5', 'e7e5', 'e7e6', 'c7c6'],
    'rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b': ['g8f6', 'd7d5', 'e7e6', 'f7f5'],
    'rnbqkbnr/pppppppp/8/8/8/5N2/PPPPPPPP/RNBQKB1R b': ['d7d5', 'g8f6', 'c7c5', 'b7b6'],
    'rnbqkbnr/pppppppp/8/8/2P5/8/PP1PPPPP/RNBQKBNR b': ['g8f6', 'e7e5', 'c7c5', 'e7e6'],
    'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w': ['g1f3', 'b1c3', 'f1c4', 'd2d4'],
    'rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w': ['g1f3', 'b1c3', 'd2d4', 'c2c3'],
    'rnbqkbnr/ppp1pppp/8/3p4/3P4/8/PPP1PPPP/RNBQKBNR w': ['c2c4', 'g1f3', 'c1f4', 'e2e3'],
    'rnbqkb1r/pppppppp/5n2/8/3P4/8/PPP1PPPP/RNBQKBNR w': ['c2c4', 'g1f3', 'c1g5', 'c1f4'],
    'rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b': ['b8c6', 'g8f6', 'd7d6', 'd7d5'],
    'rnbqkbnr/pp1ppppp/8/2p5/4P3/5N2/PPPP1PPP/RNBQKB1R b': ['d7d6', 'b8c6', 'e7e6', 'g8f6'],
    'rnbqkbnr/ppp1pppp/8/3p4/2PP4/8/PP2PPPP/RNBQKBNR b': ['e7e6', 'c7c6', 'd5c4', 'g8f6'],
  };

  function bookMove(fen, legalMoves) {
    const key = fen.split(' ').slice(0, 2).join(' ');
    const list = BOOK[key];
    if (!list) return null;
    const usable = list.filter((uci) => legalAllows(legalMoves, uci));
    if (!usable.length) return null;
    return usable[Math.floor(Math.random() * usable.length)];
  }
  function legalAllows(legalMoves, uci) {
    if (!legalMoves) return false;
    const f = uci.slice(0, 2), t = uci.slice(2, 4);
    for (const m of legalMoves) {
      if (m.from === f && m.to === t) {
        if (m.promotion) return (uci[4] || 'q') === String(m.promotion).toLowerCase()[0] || String(m.promotion)[0].toLowerCase() === (uci[4] || 'q');
        return !uci[4];
      }
    }
    return false;
  }

  // ---------------------------------------------------------------- UI
  const HOST_ID = 'vanta-chess-autopilot';
  const ui = { host: null, root: null, status: null, eval1: null, eval2: null, dot: null, toggle: null, powerState: null, efill: null, minBtn: null, body: null, wrap: null };

  const CSS = `
    * { box-sizing: border-box; }
    button { background: none; border: 0; padding: 0; cursor: pointer; font: inherit; color: inherit; }
    input { font: inherit; color: inherit; }
    .wrap { all: initial; display: block; position: relative; width: 304px; overflow: hidden; user-select: none; box-sizing: border-box;
            color: #e7edf6; font-size: 12px; line-height: 1.4; text-align: left;
            font-family: "Inter", "Segoe UI Variable Text", "Segoe UI", system-ui, -apple-system, sans-serif;
            -webkit-font-smoothing: antialiased;
            background:
              radial-gradient(120% 90% at 100% -10%, rgba(91,157,255,.17) 0%, rgba(91,157,255,0) 55%),
              radial-gradient(90% 80% at 0% 110%, rgba(52,211,153,.10) 0%, rgba(52,211,153,0) 55%),
              linear-gradient(180deg, rgba(17,23,36,.95) 0%, rgba(9,13,21,.97) 100%);
            border: 1px solid rgba(148,163,184,.16); border-radius: 16px;
            box-shadow: 0 24px 60px -18px rgba(0,0,0,.78), 0 2px 8px rgba(0,0,0,.35), inset 0 1px 0 rgba(255,255,255,.07);
            backdrop-filter: blur(16px) saturate(140%); -webkit-backdrop-filter: blur(16px) saturate(140%);
            animation: rise .35s cubic-bezier(.2,.8,.2,1) both; }
    @keyframes rise { from { opacity: 0; } to { opacity: 1; } }
    .wrap::before { content: ""; position: absolute; left: 0; right: 0; top: 0; height: 1px; pointer-events: none;
                    background: linear-gradient(90deg, rgba(91,157,255,0), rgba(140,196,255,.6), rgba(52,211,153,0)); }

    .hdr { display: flex; align-items: center; gap: 9px; padding: 11px 11px 10px 13px; cursor: grab;
           border-bottom: 1px solid rgba(148,163,184,.08); }
    .hdr:active { cursor: grabbing; }
    .dot { width: 8px; height: 8px; border-radius: 50%; background: #34d399; flex: none;
           box-shadow: 0 0 0 3px rgba(52,211,153,.16), 0 0 12px rgba(52,211,153,.75); transition: background .25s, box-shadow .25s; }
    .dot.off { background: #f87171; box-shadow: 0 0 0 3px rgba(248,113,113,.16), 0 0 12px rgba(248,113,113,.7); }
    .dot.wait { background: #fbbf24; box-shadow: 0 0 0 3px rgba(251,191,36,.16), 0 0 12px rgba(251,191,36,.7); }
    .logo { width: 24px; height: 24px; border-radius: 7px; display: grid; place-items: center; flex: none;
            font-size: 15px; line-height: 1; color: #dbeafe; text-shadow: 0 1px 2px rgba(0,0,0,.5);
            background: linear-gradient(145deg, rgba(91,157,255,.34), rgba(52,211,153,.16));
            border: 1px solid rgba(148,163,184,.22); box-shadow: inset 0 1px 0 rgba(255,255,255,.12); }
    .title { flex: 1; font-size: 10.5px; font-weight: 700; letter-spacing: .15em; color: #eef3fa; white-space: nowrap; }
    .kbd { font: 600 9.5px/1 "Cascadia Code", "JetBrains Mono", ui-monospace, Consolas, monospace; color: #93a4ba;
           padding: 4px 5px; border-radius: 5px; border: 1px solid rgba(148,163,184,.2); background: rgba(148,163,184,.08); letter-spacing: .02em; }
    .min { width: 22px; height: 22px; border-radius: 6px; display: grid; place-items: center; flex: none;
           color: #93a4ba; transition: background .15s, color .15s; }
    .min:hover { background: rgba(148,163,184,.14); color: #e7edf6; }
    .min svg { width: 12px; height: 12px; transition: transform .22s ease; }
    .wrap.collapsed .min svg { transform: rotate(-90deg); }

    .body { padding: 9px 13px 11px; display: block; }
    .wrap.collapsed .body { display: none; }

    .status { font-size: 12px; font-weight: 500; color: #aebdd1; min-height: 17px; line-height: 1.4;
              white-space: nowrap; overflow: hidden; text-overflow: ellipsis; transition: color .2s; }
    .status.good { color: #6ee7b7; }
    .status.warn { color: #fcd34d; }
    .status.bad { color: #fca5a5; }

    .power { display: flex; align-items: center; gap: 10px; width: 100%; margin: 9px 0 10px; padding: 9px 11px 9px 12px;
             border-radius: 12px; text-align: left; border: 1px solid rgba(52,211,153,.32);
             background: linear-gradient(135deg, rgba(52,211,153,.15) 0%, rgba(56,189,248,.07) 100%);
             box-shadow: inset 0 1px 0 rgba(255,255,255,.06);
             transition: border-color .2s, background .2s, transform .12s; }
    .power:hover { border-color: rgba(52,211,153,.55); }
    .power:active { transform: scale(.985); }
    .power.off { border-color: rgba(248,113,113,.3);
                 background: linear-gradient(135deg, rgba(248,113,113,.14) 0%, rgba(248,113,113,.04) 100%); }
    .power.off:hover { border-color: rgba(248,113,113,.5); }
    .power-txt { flex: 1; display: flex; flex-direction: column; gap: 1px; min-width: 0; }
    .power-name { font-size: 11px; font-weight: 700; letter-spacing: .11em; text-transform: uppercase; color: #dbe6f4; }
    .power-state { font: 700 9.5px/1.3 "Cascadia Code", "JetBrains Mono", ui-monospace, Consolas, monospace; letter-spacing: .08em; color: #34d399; }
    .power.off .power-state { color: #f87171; }
    .switch { position: relative; width: 40px; height: 22px; border-radius: 999px; flex: none;
              background: linear-gradient(135deg, #10b981, #0ea5e9);
              box-shadow: inset 0 1px 3px rgba(0,0,0,.35), 0 0 14px rgba(16,185,129,.35);
              transition: background .2s, box-shadow .2s; }
    .switch::after { content: ""; position: absolute; top: 2px; left: 20px; width: 18px; height: 18px; border-radius: 50%;
                     background: #f8fafc; box-shadow: 0 1px 3px rgba(0,0,0,.45);
                     transition: left .2s cubic-bezier(.3,1.4,.5,1); }
    .power.off .switch { background: #2a3342; box-shadow: inset 0 1px 3px rgba(0,0,0,.4); }
    .power.off .switch::after { left: 2px; }

    .card { margin: 0 0 11px; padding: 9px 11px 10px; border-radius: 11px;
            background: rgba(3,7,14,.5); border: 1px solid rgba(148,163,184,.12);
            box-shadow: inset 0 1px 0 rgba(255,255,255,.03); }
    .eval { display: flex; align-items: baseline; gap: 8px; min-height: 21px; white-space: nowrap; overflow: hidden; }
    .eval .sc { font: 700 17px/1 "Cascadia Code", "JetBrains Mono", ui-monospace, Consolas, monospace;
                letter-spacing: -.02em; color: #e7edf6; font-variant-numeric: tabular-nums; flex: none; transition: color .2s; }
    .eval .sc.pos { color: #5eead4; }
    .eval .sc.neg { color: #fca5a5; }
    .eval .sc.flat { color: #dbe5f3; }
    .eval .sc.mate { color: #fcd34d; }
    .eval .sc.idle { color: #55647a; font-size: 13px; letter-spacing: .12em; }
    .eval .sc.book { color: #93c5fd; font-size: 13px; letter-spacing: .03em; }
    .eval .meta { font: 500 10px/1.3 "Cascadia Code", "JetBrains Mono", ui-monospace, Consolas, monospace; color: #8fa0b8;
                  overflow: hidden; text-overflow: ellipsis; flex: 1; min-width: 0; }
    .eval2 { font: 500 10px/1.5 "Cascadia Code", "JetBrains Mono", ui-monospace, Consolas, monospace; color: #66778e;
             min-height: 15px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; margin-top: 3px; }
    .ebar { position: relative; height: 3px; margin-top: 8px; border-radius: 99px; background: rgba(148,163,184,.14); }
    .ebar::after { content: ""; position: absolute; left: 50%; top: -1px; bottom: -1px; width: 1px; background: rgba(255,255,255,.24); }
    .efill { position: absolute; top: 0; bottom: 0; left: 50%; width: 0; border-radius: 99px;
             background: linear-gradient(90deg, #34d399, #5b9dff); transition: width .25s ease, left .25s ease, background .25s; }
    .efill.neg { background: linear-gradient(90deg, #f87171, #fb923c); }

    .sect { display: flex; flex-direction: column; gap: 10px; margin: 0 0 11px; }
    .field { display: flex; flex-direction: column; gap: 5px; }
    .field-top { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
    .lbl { font-size: 10px; font-weight: 600; letter-spacing: .11em; text-transform: uppercase; color: #8697ae; }
    .val { font: 600 11px/1 "Cascadia Code", "JetBrains Mono", ui-monospace, Consolas, monospace; color: #dbe5f3;
           font-variant-numeric: tabular-nums; }
    input[type=range] { -webkit-appearance: none; appearance: none; display: block; width: 100%; height: 16px; margin: 0;
                        background: transparent; cursor: pointer; --p: 50%; }
    input[type=range]::-webkit-slider-runnable-track { height: 4px; border-radius: 99px;
      background: linear-gradient(90deg, #5b9dff 0%, #5b9dff var(--p), rgba(148,163,184,.16) var(--p), rgba(148,163,184,.16) 100%); }
    input[type=range]::-webkit-slider-thumb { -webkit-appearance: none; appearance: none; width: 14px; height: 14px; margin-top: -5px;
      border-radius: 50%; background: #f1f5fb; border: 2px solid #5b9dff;
      box-shadow: 0 0 0 3px rgba(91,157,255,.18), 0 1px 4px rgba(0,0,0,.5); transition: box-shadow .15s, transform .15s; }
    input[type=range]:hover::-webkit-slider-thumb { box-shadow: 0 0 0 5px rgba(91,157,255,.22), 0 1px 4px rgba(0,0,0,.5); }
    input[type=range]:active::-webkit-slider-thumb { transform: scale(1.08); }

    .sep { height: 1px; margin: 11px 0 9px;
           background: linear-gradient(90deg, rgba(148,163,184,0), rgba(148,163,184,.22), rgba(148,163,184,0)); }
    .sect-h { font-size: 9.5px; font-weight: 700; letter-spacing: .15em; text-transform: uppercase; color: #6f8098; margin: 0 0 3px 1px; }
    .opts { display: flex; flex-direction: column; gap: 1px; }
    .opt { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 5px 4px 5px 2px; border-radius: 8px;
           cursor: pointer; transition: background .15s; }
    .opt:hover { background: rgba(148,163,184,.07); }
    .opt-name { font-size: 11.5px; font-weight: 500; color: #c3d0e2; }
    .opt input[type=checkbox] { -webkit-appearance: none; appearance: none; position: relative; width: 30px; height: 17px; margin: 0; flex: none;
      border-radius: 999px; background: rgba(148,163,184,.22); cursor: pointer; transition: background .2s; }
    .opt input[type=checkbox]::after { content: ""; position: absolute; top: 2px; left: 2px; width: 13px; height: 13px; border-radius: 50%;
      background: #cbd5e1; box-shadow: 0 1px 2px rgba(0,0,0,.4);
      transition: left .18s cubic-bezier(.3,1.4,.5,1), background .2s; }
    .opt input[type=checkbox]:checked { background: linear-gradient(135deg, #10b981, #0ea5e9); }
    .opt input[type=checkbox]:checked::after { left: 15px; background: #f8fafc; }
    .opt:hover input[type=checkbox]:not(:checked) { background: rgba(148,163,184,.32); }

    .hint { margin-top: 9px; padding-top: 7px; border-top: 1px solid rgba(148,163,184,.1);
            color: #5f7088; font-size: 9.5px; letter-spacing: .02em; text-align: center; }
    @media (prefers-reduced-motion: reduce) { .wrap { animation: none; } * { transition: none !important; } }
  `;

  function el(tag, attrs, children) {
    const n = document.createElement(tag);
    if (attrs) for (const k in attrs) {
      if (k === 'class') n.className = attrs[k];
      else if (k === 'text') n.textContent = attrs[k];
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), attrs[k]);
      else n.setAttribute(k, attrs[k]);
    }
    if (children) for (const c of children) n.appendChild(c);
    return n;
  }

  function buildUI() {
    if (!cfg.showPanel || ui.host || !document.body) return;
    const host = document.createElement('div');
    host.id = HOST_ID;
    host.style.cssText = 'position:fixed;right:14px;bottom:14px;z-index:2147483646;';
    const root = host.attachShadow({ mode: 'open' });
    root.appendChild(el('style', { text: CSS }));

    const dot = el('span', { class: 'dot', id: 'dot' });
    const logo = el('span', { class: 'logo', text: '♞', 'aria-hidden': 'true' });
    const title = el('span', { class: 'title', text: 'CHESS AUTOPILOT' });
    const kbd = el('span', { class: 'kbd', text: 'Alt+Q' });
    const minBtn = el('button', { class: 'min', title: 'collapse' });
    minBtn.innerHTML = '<svg viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="M2.2 4.3 6 8.1l3.8-3.8" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    const hdr = el('div', { class: 'hdr' }, [dot, logo, title, kbd, minBtn]);

    const status = el('div', { class: 'status', text: 'initializing…' });

    const powerState = el('span', { class: 'power-state', text: cfg.enabled ? 'ON' : 'OFF' });
    const toggle = el('button', { class: 'power', id: 'power' }, [
      el('span', { class: 'power-txt' }, [
        el('span', { class: 'power-name', text: 'Auto-play' }),
        powerState,
      ]),
      el('span', { class: 'switch', 'aria-hidden': 'true' }),
    ]);

    const eval1 = el('div', { class: 'eval' });
    const eval2 = el('div', { class: 'eval2' });
    const efill = el('div', { class: 'efill' });
    const card = el('div', { class: 'card' }, [eval1, eval2, el('div', { class: 'ebar' }, [efill])]);

    const mtVal = el('span', { class: 'val', text: cfg.movetime + ' ms' });
    const mtRange = el('input', { type: 'range', min: '100', max: '4000', step: '50', value: String(cfg.movetime), 'aria-label': 'Think time in milliseconds' });
    const mdVal = el('span', { class: 'val', text: cfg.maxDelay + ' ms' });
    const mdRange = el('input', { type: 'range', min: '400', max: '6000', step: '100', value: String(cfg.maxDelay), 'aria-label': 'Max pause in milliseconds' });
    const paintRange = (r) => {
      const p = ((+r.value - +r.min) / (+r.max - +r.min)) * 100;
      r.style.setProperty('--p', p.toFixed(1) + '%');
    };
    paintRange(mtRange);
    paintRange(mdRange);

    const cb = (key) => {
      const c = el('input', { type: 'checkbox' });
      c.checked = !!cfg[key];
      c.addEventListener('change', () => { cfg[key] = c.checked; saveCfg(); });
      return c;
    };
    const cbHuman = cb('humanize'), cbVar = cb('variety'), cbBook = cb('book'), cbRem = cb('autoRematch'), cbDecl = cb('declineDraws');
    const opt = (label, input) => el('label', { class: 'opt' }, [el('span', { class: 'opt-name', text: label }), input]);

    const body = el('div', { class: 'body' }, [
      status,
      toggle,
      card,
      el('div', { class: 'sect' }, [
        el('div', { class: 'field' }, [el('div', { class: 'field-top' }, [el('span', { class: 'lbl', text: 'Think' }), mtVal]), mtRange]),
        el('div', { class: 'field' }, [el('div', { class: 'field-top' }, [el('span', { class: 'lbl', text: 'Max pause' }), mdVal]), mdRange]),
      ]),
      el('div', { class: 'sep' }),
      el('div', { class: 'sect-h', text: 'Settings' }),
      el('div', { class: 'opts' }, [
        opt('Human timing', cbHuman),
        opt('Variety', cbVar),
        opt('Opening book', cbBook),
        opt('Auto-rematch', cbRem),
        opt('Decline draws', cbDecl),
      ]),
      el('div', { class: 'hint', text: 'drag header to move · Alt+Q toggles' }),
    ]);

    const wrap = el('div', { class: 'wrap' }, [hdr, body]);
    root.appendChild(wrap);

    // keep the card inside the viewport after collapse/expand, window resize, or a restored
    // position saved at a different panel height (a collapsed drag + expand used to push it
    // below the bottom edge)
    const clampHost = () => {
      const r = host.getBoundingClientRect();
      if (!r.width || !r.height) return; // not laid out yet
      const maxX = Math.max(0, window.innerWidth - r.width);
      const maxY = Math.max(0, window.innerHeight - r.height);
      const x = Math.max(0, Math.min(maxX, r.left));
      const y = Math.max(0, Math.min(maxY, r.top));
      if (Math.abs(x - r.left) > 0.5 || Math.abs(y - r.top) > 0.5) {
        host.style.right = 'auto'; host.style.bottom = 'auto';
        host.style.left = x + 'px'; host.style.top = y + 'px';
      }
    };

    toggle.addEventListener('click', () => toggleEnabled());
    minBtn.addEventListener('click', () => { wrap.classList.toggle('collapsed'); clampHost(); });
    window.addEventListener('resize', clampHost);
    mtRange.addEventListener('input', () => { cfg.movetime = +mtRange.value; mtVal.textContent = cfg.movetime + ' ms'; paintRange(mtRange); saveCfg(); });
    mdRange.addEventListener('input', () => { cfg.maxDelay = +mdRange.value; mdVal.textContent = cfg.maxDelay + ' ms'; paintRange(mdRange); saveCfg(); });

    // drag by header
    let drag = null;
    hdr.addEventListener('pointerdown', (ev) => {
      if (minBtn === ev.target || (minBtn.contains && minBtn.contains(ev.target))) return;
      const r = host.getBoundingClientRect();
      drag = { dx: ev.clientX - r.left, dy: ev.clientY - r.top };
      host.style.right = 'auto'; host.style.bottom = 'auto';
      host.style.left = r.left + 'px'; host.style.top = r.top + 'px';
      try { hdr.setPointerCapture(ev.pointerId); } catch (_) {}
    });
    hdr.addEventListener('pointermove', (ev) => {
      if (!drag) return;
      host.style.left = Math.max(0, Math.min(window.innerWidth - 60, ev.clientX - drag.dx)) + 'px';
      host.style.top = Math.max(0, Math.min(window.innerHeight - 30, ev.clientY - drag.dy)) + 'px';
    });
    hdr.addEventListener('pointerup', () => { drag = null; });

    document.body.appendChild(host);
    Object.assign(ui, { host, root, status, eval1, eval2, dot, toggle, powerState, efill, minBtn, body, wrap, dotEl: dot });

    // restore saved position
    try {
      const pos = JSON.parse(localStorage.getItem(CFG_KEY + '.pos') || 'null');
      if (pos) { host.style.right = 'auto'; host.style.bottom = 'auto'; host.style.left = pos.x + 'px'; host.style.top = pos.y + 'px'; }
    } catch (_) {}
    clampHost();
    setTimeout(clampHost, 450); // re-clamp after fonts/styles settle
    hdr.addEventListener('pointerup', () => {
      const r = host.getBoundingClientRect();
      try { localStorage.setItem(CFG_KEY + '.pos', JSON.stringify({ x: r.left, y: r.top })); } catch (_) {}
    });
    refreshToggleUI();
    setEval(null);
  }

  function refreshToggleUI() {
    if (!ui.toggle) return;
    const on = !!cfg.enabled;
    ui.toggle.classList.toggle('off', !on);
    if (ui.powerState) ui.powerState.textContent = on ? 'ON' : 'OFF';
  }

  function toggleEnabled() {
    cfg.enabled = !cfg.enabled;
    saveCfg();
    refreshToggleUI();
    if (!cfg.enabled) setStatus('paused — press Alt+Q to resume', 'warn');
    else {
      lastHandledFen = '';
      for (const k in attempts) delete attempts[k];
      setStatus('resuming…', '');
    }
  }

  function setStatus(text, kind) {
    if (!ui.status) return;
    ui.status.textContent = text;
    ui.status.className = 'status' + (kind ? ' ' + kind : '');
    if (ui.dot) ui.dot.className = 'dot' + (kind === 'bad' ? ' off' : kind === 'warn' ? ' wait' : '');
  }

  function setEval(info, chosenUci) {
    if (!ui.eval1) return;
    const bar = ui.efill;
    const paintBar = (cls, leftPct, widthPct) => {
      if (!bar) return;
      bar.className = 'efill' + (cls ? ' ' + cls : '');
      bar.style.left = leftPct + '%';
      bar.style.width = widthPct + '%';
    };
    if (!info) {
      ui.eval1.textContent = '';
      ui.eval1.appendChild(el('span', { class: 'sc idle', text: '· · ·' }));
      ui.eval1.appendChild(el('span', { class: 'meta', text: ' waiting for search' }));
      ui.eval2.textContent = '';
      paintBar('', 50, 0);
      return;
    }
    let scCls, scTxt, meta;
    if (info.book) {
      scCls = 'book';
      scTxt = 'book';
      meta = chosenUci || (info.pv && info.pv[0]) || '';
      paintBar('', 50, 0);
    } else {
      const kn = info.nodes >= 1000 ? Math.round(info.nodes / 1000) + 'k' : String(info.nodes);
      meta = `d${info.depth} · ${kn}n · ${info.timeMs}ms · ${chosenUci}`;
      if (info.mate) {
        scCls = 'mate';
        scTxt = '#' + (info.mate > 0 ? '' : '-') + Math.abs(info.mate);
        paintBar(info.mate < 0 ? 'neg' : '', info.mate < 0 ? 0 : 50, 50);
      } else {
        const neg = info.score < 0;
        const flat = Math.abs(info.score) < 40; // within ±0.4: dead even, neutral color
        scCls = flat ? 'flat' : neg ? 'neg' : 'pos';
        scTxt = (neg ? '' : '+') + (info.score / 100).toFixed(2);
        // eval bar: centre tick = 0.00, half-width = ±12 pawns, slivers under 1.5% hidden
        const pct = Math.min(50, Math.abs(info.score) / 1200 * 50);
        const shown = pct < 1.5 ? 0 : pct;
        paintBar(neg && !flat ? 'neg' : '', neg ? 50 - shown : 50, shown);
      }
    }
    ui.eval1.textContent = '';
    ui.eval1.appendChild(el('span', { class: 'sc ' + scCls, text: scTxt }));
    ui.eval1.appendChild(el('span', { class: 'meta', text: ' ' + meta }));
    ui.eval2.textContent = info.pv && info.pv.length > 1 ? 'pv ' + info.pv.slice(0, 7).join(' ') : '';
  }

  // ---------------------------------------------------------------- board access
  let lastHandledFen = '';
  const attempts = Object.create(null);
  let busy = false;
  const domTrack = { rights: 15 };

  function getCtx() {
    const cands = [];
    for (const s of ['#board-single', '#board-play-computer', 'wc-chess-board', 'chess-board', '#board-analysis-board']) {
      document.querySelectorAll(s).forEach((n) => { if (!cands.includes(n)) cands.push(n); });
    }
    if (!cands.length) return null;
    let el = null, game = null;
    for (const c of cands) {
      try { if (c.game && typeof c.game.getFEN === 'function') { el = c; game = c.game; break; } } catch (_) {}
    }
    if (!el) {
      el = cands[0];
      try { if (el.game && typeof el.game.getFEN === 'function') game = el.game; } catch (_) {}
    }
    return { el, game };
  }

  const sideNumToChar = (n) => {
    if (n === 1 || n === 'w' || n === 'white') return 'w';
    if (n === 2 || n === 'b' || n === 'black') return 'b';
    return null;
  };

  // DOM fallback: placement from .piece.square-XY (X = file 1..8, Y = rank 1..8, board coords)
  function readDomFEN(el) {
    let nodes;
    try { nodes = el.querySelectorAll('.piece'); } catch (_) { return null; }
    if (!nodes || !nodes.length) return null;
    const grid = new Int8Array(64);
    let count = 0;
    for (const p of nodes) {
      let color = 0, type = 0, sq = -1;
      for (const c of p.classList) {
        if (c.length === 2 && (c[0] === 'w' || c[0] === 'b')) {
          const t = ' pnbrqk'.indexOf(c[1]);
          if (t > 0) { color = c[0] === 'w' ? 1 : -1; type = t; }
        } else if (c.length === 9 && c.startsWith('square-')) {
          const f = +c[7] - 1, r = +c[8] - 1;
          if (f >= 0 && f < 8 && r >= 0 && r < 8) sq = r * 8 + f;
        }
      }
      if (type && color && sq >= 0) { grid[sq] = color * type; count++; }
    }
    if (!count) return null;
    const at = (r, f) => grid[r * 8 + f];
    const startLike = count === 32 && at(0, 4) === 6 && at(0, 3) === 5 && at(0, 0) === 4 && at(0, 7) === 4 &&
      at(7, 4) === -6 && at(7, 3) === -5 && at(7, 0) === -4 && at(7, 7) === -4;
    if (startLike) domTrack.rights = 15;
    if (at(0, 4) !== 6) domTrack.rights &= ~3;
    if (at(0, 0) !== 4) domTrack.rights &= ~2;
    if (at(0, 7) !== 4) domTrack.rights &= ~1;
    if (at(7, 4) !== -6) domTrack.rights &= ~12;
    if (at(7, 0) !== -4) domTrack.rights &= ~8;
    if (at(7, 7) !== -4) domTrack.rights &= ~4;

    const hl = [];
    try {
      el.querySelectorAll('.highlight').forEach((h) => {
        for (const c of h.classList) {
          if (c.length === 9 && c.startsWith('square-')) hl.push((+c[8] - 1) * 8 + (+c[7] - 1));
        }
      });
    } catch (_) {}
    let turn = 0;
    for (const s of hl) { if (grid[s]) { turn = grid[s] > 0 ? -1 : 1; break; } }
    if (!turn) turn = startLike ? 1 : 1;

    let placement = '';
    for (let r = 7; r >= 0; r--) {
      let empty = 0;
      for (let f = 0; f < 8; f++) {
        const p = grid[r * 8 + f];
        if (!p) { empty++; continue; }
        if (empty) { placement += empty; empty = 0; }
        const ch = ' pnbrqk'[Math.abs(p)];
        placement += p > 0 ? ch.toUpperCase() : ch;
      }
      if (empty) placement += empty;
      if (r) placement += '/';
    }
    let cr = '';
    if (domTrack.rights & 1) cr += 'K';
    if (domTrack.rights & 2) cr += 'Q';
    if (domTrack.rights & 4) cr += 'k';
    if (domTrack.rights & 8) cr += 'q';
    return {
      placement,
      fen: placement + ' ' + (turn === 1 ? 'w' : 'b') + ' ' + (cr || '-') + ' - 0 1',
      turn: turn === 1 ? 'w' : 'b',
    };
  }

  // Returns { fen, myColor, turnColor, myTurn, legalMoves, stale, gameOver, source }
  function readState(ctx) {
    const out = { fen: null, myColor: null, turnColor: null, myTurn: false, legalMoves: null, stale: false, gameOver: false, source: 'none' };
    const g = ctx.game;
    if (g) {
      try {
        let fen = null;
        try { fen = g.getFEN(); } catch (_) {}
        if (typeof fen === 'string' && fen.split(' ').length >= 4) {
          out.fen = fen;
          const parts = fen.split(' ');
          out.turnColor = parts[1] === 'b' ? 'b' : 'w';
          let as = null, turn = null;
          try { if (typeof g.getPlayingAs === 'function') as = g.getPlayingAs(); } catch (_) {}
          try { if (typeof g.getTurn === 'function') turn = g.getTurn(); } catch (_) {}
          out.myColor = sideNumToChar(as);
          const turnNum = sideNumToChar(turn);
          if (turnNum && turnNum !== out.turnColor) out.stale = true;
          if (typeof g.getLegalMoves === 'function') {
            try { const lm = g.getLegalMoves(); if (Array.isArray(lm)) out.legalMoves = lm; } catch (_) {}
          }
          try { if (typeof g.isGameOver === 'function') out.gameOver = !!g.isGameOver(); } catch (_) {}
          out.source = 'game';
        }
      } catch (_) {}
    }
    if (!out.fen) {
      const dom = readDomFEN(ctx.el);
      if (dom) {
        out.fen = dom.fen;
        out.turnColor = dom.turn;
        out.source = 'dom';
        out.myColor = ctx.el.classList && ctx.el.classList.contains('flipped') ? 'b' : 'w';
      }
    }
    out.myTurn = !!out.myColor && out.myColor === out.turnColor;
    return out;
  }

  function readMyClockMs() {
    try {
      const active = document.querySelector('.clock-component.clock-player-turn');
      if (!active) return null;
      const txt = (active.textContent || '').trim();
      let m = txt.match(/(\d+):(\d+(?:\.\d+)?)/);
      if (m) return (+m[1]) * 60000 + parseFloat(m[2]) * 1000;
      m = txt.match(/^(\d+(?:\.\d+)?)$/);
      if (m) return parseFloat(m[1]) * 1000;
    } catch (_) {}
    return null;
  }

  // log-normal thinking pause, shorter on forced/obvious positions, capped by own clock
  function humanDelay(legalCount) {
    const lo = Math.max(80, +cfg.minDelay || 250);
    const hi = Math.max(lo + 150, +cfg.maxDelay || 2400);
    const typical = lo + (hi - lo) * 0.26;
    let z = 0;
    for (let i = 0; i < 4; i++) z += Math.random();
    z = (z - 2) / 0.5774;
    let d = Math.exp(Math.log(typical) + 0.45 * z);
    if (legalCount <= 3) d *= 0.5; else if (legalCount <= 8) d *= 0.8; else if (legalCount >= 32) d *= 1.12;
    if (Math.random() < 0.045) d *= 1.9;
    const clock = readMyClockMs();
    if (clock != null && clock > 0) d = Math.min(d, Math.max(120, clock * 0.07));
    return Math.round(Math.max(lo * 0.5, Math.min(hi * 1.6, d)));
  }

  // ---------------------------------------------------------------- move execution
  function waitForChange(ctx, beforeFen, ms) {
    return new Promise((resolve) => {
      const t0 = now();
      const beforePlacement = beforeFen.split(' ')[0];
      const tick = () => {
        let changed = false;
        try {
          const f = ctx.game && typeof ctx.game.getFEN === 'function' ? ctx.game.getFEN() : null;
          if (f && f !== beforeFen) changed = true;
          if (!changed && !ctx.game) {
            const dom = readDomFEN(ctx.el);
            if (dom && dom.placement !== beforePlacement) changed = true;
          }
        } catch (_) {}
        if (changed) return resolve(true);
        if (now() - t0 >= ms) return resolve(false);
        setTimeout(tick, 45);
      };
      tick();
    });
  }

  // Same call path the chess.com UI uses on drop: board.game.move(legalMove, userGenerated)
  function playViaGame(ctx, uci) {
    const g = ctx.game;
    if (!g) return false;
    try {
      const from = uci.slice(0, 2), to = uci.slice(2, 4);
      const want = (uci[4] || 'q').toLowerCase();
      const legal = g.getLegalMoves();
      let found = null, loose = null;
      for (const m of legal) {
        if (m.from !== from || m.to !== to) continue;
        if (m.promotion) {
          const got = String(m.promotion).toLowerCase()[0];
          if (got === want) { found = m; break; }
          if (!loose) loose = m;
        } else if (!found) {
          found = m;
          if (uci.length <= 4) break;
        }
      }
      if (!found) found = loose;
      if (!found) return false;
      const moveObj = Object.assign({}, found, { animate: false, userGenerated: true });
      if (found.promotion || uci.length > 4) moveObj.promotion = want;
      g.move(moveObj);
      return true;
    } catch (err) {
      console.warn('[autopilot] game.move failed:', err);
      return false;
    }
  }

  function boardGeom(ctx, sq) {
    const el = ctx.el;
    const file = sq.charCodeAt(0) - 97, rank = +sq[1] - 1;
    const piece = el.querySelector(`.piece.square-${file + 1}${rank + 1}`);
    if (piece) {
      const r = piece.getBoundingClientRect();
      if (r.width > 4 && r.height > 4) return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }
    const inner = el.querySelector('.board') || el;
    const rect = inner.getBoundingClientRect();
    const sqSize = Math.min(rect.width, rect.height) / 8;
    if (!sqSize) return null;
    const flipped = !!(el.classList && el.classList.contains('flipped'));
    const col = flipped ? 7 - file : file;
    const row = flipped ? rank : 7 - rank;
    return { x: rect.left + (col + 0.5) * sqSize, y: rect.top + (row + 0.5) * sqSize };
  }

  function firePointer(x, y, kind, buttons) {
    const target = document.elementFromPoint(x, y) || document.body;
    if (!target) return;
    const base = { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, screenX: x, screenY: y, view: window, button: 0, buttons: buttons };
    const pbase = Object.assign({}, base, { pointerId: 1, pointerType: 'mouse', isPrimary: true, width: 1, height: 1, pressure: buttons ? 0.5 : 0 });
    if (kind === 'down') {
      target.dispatchEvent(new PointerEvent('pointerover', pbase));
      target.dispatchEvent(new MouseEvent('mouseover', base));
      target.dispatchEvent(new PointerEvent('pointermove', pbase));
      target.dispatchEvent(new MouseEvent('mousemove', base));
      target.dispatchEvent(new PointerEvent('pointerdown', Object.assign({}, pbase, { buttons: 1, pressure: 0.5 })));
      target.dispatchEvent(new MouseEvent('mousedown', Object.assign({}, base, { buttons: 1 })));
    } else if (kind === 'move') {
      target.dispatchEvent(new PointerEvent('pointermove', pbase));
      target.dispatchEvent(new MouseEvent('mousemove', base));
    } else {
      target.dispatchEvent(new PointerEvent('pointerup', Object.assign({}, pbase, { buttons: 0, pressure: 0 })));
      target.dispatchEvent(new MouseEvent('mouseup', Object.assign({}, base, { buttons: 0 })));
      target.dispatchEvent(new MouseEvent('click', Object.assign({}, base, { buttons: 0 })));
    }
  }

  function clickAt(x, y) {
    firePointer(x, y, 'move', 0);
    firePointer(x, y, 'down', 1);
    firePointer(x, y, 'up', 0);
  }

  async function pickPromotion(uci) {
    if (uci.length <= 4) return;
    await sleep(160);
    const promo = uci[4].toLowerCase();
    const sel = `[data-piece="${promo}"], .promotion-piece.${promo}, .promotion-piece.w${promo}, .promotion-piece.b${promo}`;
    const node = document.querySelector(sel);
    if (node) { try { node.click(); } catch (_) {} }
  }

  async function pointerPlay(ctx, uci, mode) {
    const a = boardGeom(ctx, uci.slice(0, 2));
    const b = boardGeom(ctx, uci.slice(2, 4));
    if (!a || !b) return false;
    if (mode === 'click') {
      clickAt(a.x, a.y);
      await sleep(70 + Math.random() * 90);
      firePointer(b.x, b.y, 'move', 0);
      clickAt(b.x, b.y);
    } else {
      // drag with curved jittered path
      firePointer(a.x, a.y, 'move', 0);
      firePointer(a.x, a.y, 'down', 1);
      const steps = 5 + Math.floor(Math.random() * 4);
      const cx = (a.x + b.x) / 2 + (Math.random() - 0.5) * 46;
      const cy = (a.y + b.y) / 2 + (Math.random() - 0.5) * 46;
      for (let i = 1; i <= steps; i++) {
        const t = i / steps, u = 1 - t;
        const x = u * u * a.x + 2 * u * t * cx + t * t * b.x;
        const y = u * u * a.y + 2 * u * t * cy + t * t * b.y;
        await sleep(9 + Math.random() * 11);
        firePointer(x, y, 'move', 1);
      }
      firePointer(b.x, b.y, 'up', 0);
    }
    await pickPromotion(uci);
    return true;
  }

  async function executeMove(ctx, uci, beforeFen) {
    if (ctx.game) {
      if (playViaGame(ctx, uci)) {
        if (await waitForChange(ctx, beforeFen, 1100)) return { ok: true, method: 'api' };
      }
    }
    for (const mode of ['drag', 'click']) {
      if (await pointerPlay(ctx, uci, mode)) {
        if (await waitForChange(ctx, beforeFen, 1300)) return { ok: true, method: mode };
      }
      try { firePointer(2, window.innerHeight - 2, 'up', 0); } catch (_) {}
      await sleep(140);
    }
    return { ok: false };
  }

  // ---------------------------------------------------------------- game lifecycle
  const REMATCH_RE = /rematch|play again|new game|new opponent|play next|next game/i;
  let lastRematchClick = 0;

  function tryRematch() {
    if (!cfg.autoRematch) return false;
    if (now() - lastRematchClick < 2500) return false;
    // Live chess.com (verified 2026-12): the game-over modal is
    // .game-over-modal-shell-buttons > .game-over-secondary-actions-row-component > button,
    // the Rematch button carries no data-cy and a hashed cc-button class, so text matching
    // inside the modal containers is the load-bearing path.
    const sels = [
      '[data-cy="new-game-index-btn"]', '[data-cy="rematch-button"]',
      'button[data-cy*="rematch"]', 'button[class*="rematch"]',
      '.game-over-modal-shell-buttons button', '.game-over-modal-content button',
      '.modal-game-over-component button', '.game-over-buttons-component button',
      '.rematch-component button', '.board-modal-component button',
      '.board-modal-container-container button', '[data-cy="game-over-modal"] button',
      '[class*="game-over"] button',
    ];
    for (const sel of sels) {
      let nodes;
      try { nodes = document.querySelectorAll(sel); } catch (_) { continue; }
      for (const btn of nodes) {
        const txt = (btn.textContent || '').replace(/\s+/g, ' ').trim();
        if (!REMATCH_RE.test(txt)) continue;
        if (btn.disabled) continue;
        const rect = btn.getBoundingClientRect();
        if (!rect.width || !rect.height) continue;
        try {
          btn.click();
          lastRematchClick = now();
          lastHandledFen = '';
          for (const k in attempts) delete attempts[k];
          setStatus('rematch clicked', 'good');
          return true;
        } catch (_) {}
      }
    }
    return false;
  }

  function declineDraws() {
    if (!cfg.declineDraws) return;
    try {
      const nodes = document.querySelectorAll(
        '[class*="draw-offer"] button, [class*="drawOffer"] button, [data-cy*="draw-offer"] button, ' +
        '[data-cy*="drawOffer"] button, [data-cy="decline-draw"], [class*="draw-offer-decline"], ' +
        '[class*="draw-offer-reject"], [class*="draw-offer-dismiss"]'
      );
      for (const b of nodes) {
        const cls = typeof b.className === 'string' ? b.className : '';
        const cy = b.getAttribute('data-cy') || '';
        const txt = (b.textContent || '').replace(/\s+/g, ' ').trim();
        // never touch the accept control (class/data-cy/text all say "accept")
        if (/accept/i.test(cls) || /accept/i.test(cy) || /^accept/i.test(txt)) continue;
        const isDecline = /decline|reject|dismiss|cancel|close/i.test(cls + ' ' + cy) ||
          /decline|reject|no thanks|dismiss|^x$|^×$|^✕$/i.test(txt);
        if (!isDecline) continue;
        const r = b.getBoundingClientRect();
        if (r.width && r.height) b.click();
      }
    } catch (_) {}
  }

  // ---------------------------------------------------------------- think + play
  async function thinkAndPlay(ctx, st) {
    const fen = st.fen;
    let pos;
    try { pos = new Position(fen); } catch (err) { setStatus('unparseable position', 'bad'); lastHandledFen = fen; return; }

    const status = pos.status();
    if (status !== 'playing') {
      setStatus(status === 'checkmate' ? 'checkmate — game over' : 'draw — ' + status, 'warn');
      lastHandledFen = fen;
      tryRematch();
      return;
    }

    const legal = st.legalMoves;
    let chosen = null, info = null;

    if (cfg.book) {
      const bm = bookMove(fen, legal);
      if (bm) {
        chosen = bm;
        info = { uci: bm, score: 0, mate: 0, depth: 0, nodes: 0, timeMs: 0, pv: [bm], top: [{ uci: bm, score: 0 }], book: true };
      }
    }

    if (chosen) {
      setEval(info, chosen);
      if (cfg.humanize) await sleep(humanDelay(legal ? legal.length : 24));
    } else {
      const legalCount = legal ? legal.length : 30;
      const delay = cfg.humanize ? humanDelay(legalCount) : 0;
      const budget = cfg.humanize
        ? Math.max(140, Math.min(+cfg.movetime || 700, delay - 60))
        : Math.max(50, +cfg.movetime || 700);

      setStatus(`thinking as ${st.myColor === 'w' ? 'white' : 'black'}…`, '');
      setEval(null);
      await sleep(0);

      const r = searcher.search(pos, { movetime: budget, maxDepth: 64 });
      if (!r.uci) { setStatus('no move found / ' + r.status, 'warn'); lastHandledFen = fen; return; }
      info = r;
      chosen = r.uci;

      // variety: sometimes take an almost-equal alternative (never when a mate is in sight).
      // r.near is built by a null-window probe pass in the engine — every entry is proven
      // within 14 cp of the best move at the completed depth, unlike the PVS `top` bounds.
      if (cfg.variety && !r.mate && Math.abs(r.score) < 1500 && Array.isArray(r.near) && r.near.length > 1 && Math.random() < 0.42) {
        chosen = r.near[1 + Math.floor(Math.random() * (r.near.length - 1))].uci;
      }
      setEval(r, chosen);
      console.log(`[autopilot] ${fen} -> ${chosen} (${r.score}${r.mate ? ', mate ' + r.mate : ''}, d${r.depth}, ${r.nodes}n, ${r.timeMs}ms)`);

      if (cfg.humanize) {
        const remain = delay - r.timeMs;
        if (remain > 0) await sleep(remain);
      }
    }

    // board must be untouched before the piece lands
    let curFen = null;
    try { curFen = ctx.game && typeof ctx.game.getFEN === 'function' ? ctx.game.getFEN() : null; } catch (_) {}
    if (curFen ? curFen !== fen : (() => { const dom = readDomFEN(ctx.el); return !dom || dom.fen !== fen; })()) {
      setStatus('position changed — re-reading', 'warn');
      return;
    }

    setStatus(`playing ${chosen}…`, 'good');
    const res = await executeMove(ctx, chosen, fen);
    if (res.ok) {
      lastHandledFen = fen;
      delete attempts[fen];
      setStatus(`played ${chosen} · ${res.method}`, 'good');
    } else {
      attempts[fen] = (attempts[fen] || 0) + 1;
      setStatus(`move ${chosen} not accepted (${attempts[fen]}/3)`, 'bad');
      if (attempts[fen] >= 3) lastHandledFen = fen;
    }
  }

  // ---------------------------------------------------------------- main loop
  async function checkOnce() {
    if (busy || !cfg.enabled) return;
    const ctx = getCtx();
    if (!ctx) { setStatus('no board on this page', 'warn'); setEval(null); return; }

    declineDraws();
    const st = readState(ctx);
    if (!st.fen) { setStatus('waiting for position…', 'warn'); return; }
    if (st.stale) { setStatus('board settling…', ''); return; }
    if (st.gameOver) {
      setStatus('game over — looking for rematch', 'warn');
      tryRematch();
      return;
    }
    if (!st.myColor) {
      // the game-over screen drops getPlayingAs; the rematch watchdog still runs
      if (tryRematch()) return;
      setStatus('no side assigned (spectating / analysis)', 'warn');
      return;
    }
    if (!st.myTurn) {
      setStatus(st.turnColor === 'w' ? "white's turn — watching" : "black's turn — watching", '');
      return;
    }
    if (st.fen === lastHandledFen) return;
    if ((attempts[st.fen] || 0) >= 3) { setStatus('move blocked — Alt+Q twice to retry', 'bad'); return; }

    busy = true;
    try {
      await thinkAndPlay(ctx, st);
    } catch (err) {
      console.warn('[autopilot]', err);
      setStatus('error: ' + (err && err.message ? err.message : err), 'bad');
    } finally {
      busy = false;
    }
  }

  let checkTimer = null, pending = false;
  function scheduleCheck(delayMs) {
    if (busy) { pending = true; return; }
    if (checkTimer) return;
    checkTimer = setTimeout(async () => {
      checkTimer = null;
      await checkOnce();
      if (pending) { pending = false; scheduleCheck(50); }
    }, delayMs == null ? 70 : delayMs);
  }

  // ---------------------------------------------------------------- observers / boot
  let observedEl = null, boardObserver = null, bodyObserver = null;

  function attachObserver() {
    const ctx = getCtx();
    if (!ctx || ctx.el === observedEl) return;
    if (boardObserver) { try { boardObserver.disconnect(); } catch (_) {} }
    observedEl = ctx.el;
    boardObserver = new MutationObserver(() => scheduleCheck(70));
    try { boardObserver.observe(observedEl, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] }); } catch (_) {}
  }

  function ensureBodyObserver() {
    if (bodyObserver || !document.body) return;
    bodyObserver = new MutationObserver((muts) => {
      for (const m of muts) {
        if (m.addedNodes && m.addedNodes.length) { scheduleCheck(90); break; }
      }
    });
    try { bodyObserver.observe(document.body, { childList: true }); } catch (_) {}
  }

  function init() {
    buildUI();
    ensureBodyObserver();
    attachObserver();

    window.addEventListener('keydown', (e) => {
      if (e.altKey && (e.code === 'KeyQ' || String(e.key).toLowerCase() === 'q')) {
        e.preventDefault();
        e.stopPropagation();
        toggleEnabled();
      }
    }, true);

    setInterval(() => { buildUI(); ensureBodyObserver(); attachObserver(); }, 1200);
    setInterval(() => scheduleCheck(0), 650);

    console.log('[autopilot] ready');
    scheduleCheck(250);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
})();
