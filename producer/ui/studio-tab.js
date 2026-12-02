/**
 * Equation Studio tab for the Csnister shell.
 *
 * Adds a Chat / Studio switch to the toolbar and hosts the studio in a
 * same-origin iframe, so the two share one window and the agent can drive the
 * studio. Injects its own markup and styles — index.html only has to load it.
 */
(() => {
  const PANEL_ID = 'studio-panel';
  let frame = null, ready = false, current = 'chat';
  const queued = [];

  /* ------------------------------------------------------------- styles */
  const css = `
  .seg{display:inline-flex;padding:3px;border-radius:14px;gap:2px;
    background:rgba(255,255,255,.05);border:1px solid rgba(255,255,255,.10);
    backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);margin-right:10px}
  .seg button{font:inherit;font-size:12px;color:var(--dim,rgba(244,242,249,.52));
    background:transparent;border:0;border-radius:11px;padding:6px 15px;
    cursor:pointer;transition:.16s;letter-spacing:.01em}
  .seg button:hover{color:var(--text,#F4F2F9)}
  .seg button[aria-selected="true"]{color:#241706;
    background:linear-gradient(135deg,#FFC97A,var(--amber,#FFB35C) 60%,#FF9A6E);
    box-shadow:0 2px 10px rgba(255,179,92,.28)}
  #${PANEL_ID}{position:relative;z-index:2;flex:1;min-height:0;display:none;
    padding:0 var(--gutter,18px) 14px}
  #${PANEL_ID}.on{display:flex}
  #${PANEL_ID} .wrap{flex:1;min-height:0;border-radius:18px;overflow:hidden;
    border:1px solid rgba(255,255,255,.13);background:rgba(10,10,16,.55);
    box-shadow:0 8px 30px rgba(0,0,0,.4),inset 0 1px 0 rgba(255,255,255,.12)}
  #${PANEL_ID} iframe{width:100%;height:100%;border:0;display:block;
    background:#0b0b10}
  #${PANEL_ID} .boot{display:flex;align-items:center;justify-content:center;
    height:100%;color:var(--dim,rgba(244,242,249,.52));font-size:13px;
    font-family:var(--mono,monospace)}
  body.studio-on .composer,body.studio-on #stream{display:none!important}`;

  const style = document.createElement('style');
  style.textContent = css;
  document.head.appendChild(style);

  /* -------------------------------------------------------------- panel */
  const panel = document.createElement('div');
  panel.id = PANEL_ID;
  panel.innerHTML = '<div class="wrap"><div class="boot">Studio loads when you open it.</div></div>';

  const stream = document.getElementById('stream');
  if (stream && stream.parentNode) stream.parentNode.insertBefore(panel, stream.nextSibling);
  else document.body.appendChild(panel);

  /* --------------------------------------------------------------- tabs */
  const seg = document.createElement('div');
  seg.className = 'seg';
  seg.setAttribute('role', 'tablist');
  seg.innerHTML =
    '<button role="tab" data-view="chat" aria-selected="true">Chat</button>' +
    '<button role="tab" data-view="studio" aria-selected="false">Studio</button>';
  const tools = document.querySelector('.tools');
  if (tools) tools.insertBefore(seg, tools.firstChild);
  else document.body.insertBefore(seg, document.body.firstChild);

  seg.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-view]');
    if (b && !b.disabled) show(b.dataset.view);
  });

  /* The studio is optional: if its files were never copied in, say so once
     rather than showing a broken frame. */
  let present = true;
  fetch('studio/index.html', { method: 'HEAD' })
    .then((r) => { if (!r.ok) throw 0; })
    .catch(() => {
      present = false;
      const b = seg.querySelector('[data-view="studio"]');
      b.disabled = true;
      b.style.opacity = '.4';
      b.style.cursor = 'default';
      b.title = 'Equation Studio is not installed — copy it into producer/studio/web/';
      panel.querySelector('.boot').textContent =
        'Equation Studio is not installed. Copy its built files into producer/studio/web/.';
    });

  /* ------------------------------------------------------------ loading */
  function mount() {
    if (frame || !present) return frame;
    const wrap = panel.querySelector('.wrap');
    const boot = wrap.querySelector('.boot');
    if (boot) boot.textContent = 'Starting the studio…';
    frame = document.createElement('iframe');
    frame.src = 'studio/';
    frame.title = 'Equation Studio';
    frame.allow = 'autoplay';
    frame.style.display = 'none';
    // Never detach the iframe once it is in the DOM — re-inserting it makes
    // the browser reload the page inside, which loses the studio's state.
    frame.addEventListener('load', () => {
      frame.style.display = 'block';
      if (boot) boot.remove();
    });
    wrap.appendChild(frame);
    return frame;
  }

  function show(view) {
    current = view === 'studio' ? 'studio' : 'chat';
    const on = current === 'studio';
    if (on) mount();
    panel.classList.toggle('on', on);
    document.body.classList.toggle('studio-on', on);
    seg.querySelectorAll('button').forEach((b) =>
      b.setAttribute('aria-selected', String(b.dataset.view === current)));
    if (!on) {
      const i = document.getElementById('input');
      if (i) i.focus();
    }
  }

  /* --------------------------------------------------- python <-> studio */
  function toStudio(cmd) {
    if (!frame || !ready) { queued.push(cmd); mount(); return; }
    frame.contentWindow.postMessage(cmd, '*');
  }

  function toPython(method, payload) {
    try {
      const api = window.pywebview && window.pywebview.api;
      if (api && typeof api[method] === 'function') api[method](payload);
    } catch (e) { /* shell not up yet */ }
  }

  window.addEventListener('message', (e) => {
    const m = e.data;
    if (!m || typeof m.type !== 'string' || !m.type.startsWith('studio.')) return;
    if (frame && e.source !== frame.contentWindow) return;   // only our iframe

    if (m.type === 'studio.ready') {
      ready = true;
      while (queued.length) frame.contentWindow.postMessage(queued.shift(), '*');
      return;
    }
    if (m.type === 'studio.reply') { toPython('studio_reply', JSON.stringify(m)); return; }
    if (m.type === 'studio.state') { toPython('studio_state', JSON.stringify(m.state || {})); return; }
    if (m.type === 'studio.exported' && typeof window.push === 'function') {
      const r = m.result || {};
      window.push('[+] studio: ' + (r.notes || 0) + ' notes to FL, folder ' + (r.folder || '?'));
      return;
    }
    if (m.type === 'studio.error' && typeof window.push === 'function') {
      window.push('[!] studio: ' + m.message);
    }
  });

  /* Called from Python. Opening the tab is deliberate: when the agent builds
     something, the user should see it happen rather than hunt for it. */
  window.csnisterStudio = {
    cmd(obj) {
      const c = typeof obj === 'string' ? JSON.parse(obj) : obj;
      if (current !== 'studio') show('studio');
      toStudio(c);
    },
    open() { show('studio'); },
    isOpen() { return current === 'studio'; },
  };

  show('chat');
})();
