// Gemini and ChatGPT web chats, used from Hivemind's own chat box.
// Each web account gets its own hidden browser session (cookies kept on disk), so two Google or
// two OpenAI accounts never mix. The page is never shown in the app: Hivemind types the prompt
// into it and reads the answer back. Only the sign-in step opens a small window with the site.
// Sites change their pages often. All selectors live in SITES so they are easy to fix.

const { BaseWindow, WebContentsView, session, shell } = require('electron');

const SITES = {
  gemini: {
    name: 'Gemini',
    home: process.env.HIVEMIND_GEMINI_URL || 'https://gemini.google.com/app',
    chatRe: /\/app\/[\w-]{6,}/,
    loginRe: /accounts\.google\.com|\/ServiceLogin|signin/i,
    input: ['rich-textarea div.ql-editor[contenteditable="true"]', 'div.ql-editor[contenteditable="true"]', 'div[contenteditable="true"][role="textbox"]', 'textarea'],
    send: ['button.send-button:not([disabled])', 'button[aria-label*="Send" i]:not([disabled])', 'button[data-test-id="send-button"]'],
    stop: ['button[aria-label*="Stop" i]', 'button.stop', '.send-button.stop'],
    reply: ['model-response message-content .markdown', 'model-response .markdown', 'message-content .markdown', 'model-response'],
    signIn: ['a[href*="ServiceLogin"]', 'a[aria-label^="Sign in" i]'],
  },
  chatgpt: {
    name: 'ChatGPT',
    home: process.env.HIVEMIND_CHATGPT_URL || 'https://chatgpt.com/',
    chatRe: /\/c\/[\w-]{6,}/,
    loginRe: /auth\.openai\.com|\/auth\/login|\/log-?in/i,
    input: ['#prompt-textarea', 'div.ProseMirror[contenteditable="true"]', 'textarea'],
    send: ['button[data-testid="send-button"]:not([disabled])', '#composer-submit-button:not([disabled])', 'button[aria-label*="Send" i]:not([disabled])'],
    stop: ['button[data-testid="stop-button"]', 'button[aria-label*="Stop" i]'],
    reply: ['[data-message-author-role="assistant"] .markdown', '[data-message-author-role="assistant"]'],
    signIn: ['button[data-testid="login-button"]', 'a[href*="/auth/login"]'],
  },
};

const LIMIT_RE = /(reached|hit) (your|the)( current| daily| usage)? (limit|cap)|usage cap|limit for .{0,40} until|try again (later|after|in)|out of (free )?messages|limit resets/i;
const SENT_TAG = '__hivemind_sent__';

// Runs inside the page. Finds things with the first selector that matches and turns the
// last reply into Markdown.
const PAGE_LIB = `
(() => {
  if (window.__hive) return;
  const q = (list) => { for (const s of list) { const e = document.querySelectorAll(s); if (e.length) return [...e]; } return []; };
  const md = (el) => {
    const out = [];
    const walk = (n, pre) => {
      if (n.nodeType === 3) { out.push(pre ? n.textContent : n.textContent.replace(/\\s+/g, ' ')); return; }
      if (n.nodeType !== 1) return;
      const t = n.tagName;
      if (/^(BUTTON|SVG|STYLE|SCRIPT|MAT-ICON)$/i.test(t) || n.getAttribute('aria-hidden') === 'true') return;
      if (t === 'PRE') { const code = n.querySelector('code'); const lang = ((code && code.className) || '').match(/language-([\\w+-]+)/); out.push('\\n\\n\`\`\`' + (lang ? lang[1] : '') + '\\n' + (code || n).textContent.replace(/\\n$/, '') + '\\n\`\`\`\\n\\n'); return; }
      if (t === 'CODE' && !pre) { out.push('\`' + n.textContent + '\`'); return; }
      if (t === 'BR') { out.push('\\n'); return; }
      const h = /^H([1-6])$/.exec(t);
      if (h) out.push('\\n\\n' + '#'.repeat(+h[1]) + ' ');
      else if (t === 'P' || t === 'DIV' || t === 'TABLE' || t === 'BLOCKQUOTE') out.push('\\n\\n');
      else if (t === 'LI') { const ol = n.parentElement && n.parentElement.tagName === 'OL'; out.push('\\n' + (ol ? ([...n.parentElement.children].indexOf(n) + 1) + '. ' : '- ')); }
      else if (t === 'TR') out.push('\\n|');
      else if (t === 'STRONG' || t === 'B') out.push('**');
      else if (t === 'EM' || t === 'I') out.push('*');
      for (const c of n.childNodes) walk(c, pre);
      if (t === 'STRONG' || t === 'B') out.push('**');
      else if (t === 'EM' || t === 'I') out.push('*');
      else if (t === 'TD' || t === 'TH') out.push(' |');
      else if (t === 'A' && n.href && !/^javascript/.test(n.href)) out.push(' (' + n.href + ')');
    };
    walk(el, false);
    return out.join('').replace(/[ \\t]+\\n/g, '\\n').replace(/\\n{3,}/g, '\\n\\n').trim();
  };
  window.__hive = {
    q, md,
    state(site) {
      const replies = q(site.reply);
      const last = replies[replies.length - 1];
      const stop = q(site.stop).some((b) => b.offsetParent !== null);
      const input = q(site.input)[0] || null;
      const signIn = q(site.signIn).some((b) => b.offsetParent !== null);
      const alerts = [...document.querySelectorAll('[role="alert"], .error, [data-testid*="error" i], snack-bar-container')].map((e) => e.innerText).join(' ').slice(0, 400);
      return { count: replies.length, text: last ? md(last) : '', busy: stop, hasInput: !!input, signIn, alerts };
    },
    focus(site) {
      const el = q(site.input)[0];
      if (!el) return false;
      el.focus();
      if (el.isContentEditable) { const r = document.createRange(); r.selectNodeContents(el); const s = getSelection(); s.removeAllRanges(); s.addRange(r); document.execCommand('delete'); }
      else { el.value = ''; }
      return true;
    },
    typed(site) { const el = q(site.input)[0]; return el ? (el.isContentEditable ? el.innerText : el.value).trim().length : 0; },
    send(site) { const b = q(site.send)[0]; if (b) { b.click(); return true; } return false; },
    stop(site) { const b = q(site.stop)[0]; if (b) b.click(); },
    // Count prompts the user types by hand, for the daily prompt meter.
    watch(site, tag) {
      if (window.__hiveWatch) return;
      window.__hiveWatch = true;
      const mark = () => { if (!window.__hiveAuto) console.log(tag); };
      document.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
        const el = q(site.input)[0];
        if (el && (e.target === el || el.contains(e.target)) && (el.isContentEditable ? el.innerText : el.value).trim()) mark();
      }, true);
      document.addEventListener('click', (e) => { const b = e.target.closest && e.target.closest(site.send.join(',')); if (b) mark(); }, true);
    },
  };
})();`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function chromeUA(ua) {
  // Google refuses sign-in from browsers it does not know. Look like plain Chrome.
  return String(ua).replace(/\s(Electron|hivemind|Hivemind)\/\S+/g, '');
}

class WebApps {
  constructor({ getWin, onPrompt, onSignedIn, onRejected } = {}) {
    this.onRejected = onRejected || (() => {});
    this.getWin = getWin || (() => null);
    this.onPrompt = onPrompt || (() => {});
    this.onSignedIn = onSignedIn || (() => {});
    this.views = new Map(); // agentId -> { view, site }
    this.logins = new Map(); // agentId -> sign-in window
    this.signed = {}; // agentId -> true / false, from the last look at the page
    this.runs = new Map(); // agentId -> { stopped }
  }

  siteOf(agent) {
    return SITES[agent.provider === 'gemini-web' ? 'gemini' : 'chatgpt'];
  }

  get(agent) {
    let v = this.views.get(agent.id);
    if (v && !v.view.webContents.isDestroyed()) return v;
    const partition = `persist:web-${agent.id}`;
    const ses = session.fromPartition(partition);
    ses.setUserAgent(chromeUA(ses.getUserAgent()));
    const view = new WebContentsView({
      webPreferences: { partition, contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false, spellcheck: true },
    });
    view.setBackgroundColor('#00000000');
    const site = this.siteOf(agent);
    const wc = view.webContents;
    wc.setWindowOpenHandler(({ url }) => {
      // Sign-in pop-ups stay in this account's session. Other links open in the real browser.
      if (/accounts\.google\.com|auth\.openai\.com|appleid\.apple\.com|login\.live\.com|chatgpt\.com\/auth/.test(url)) {
        return { action: 'allow', overrideBrowserWindowOptions: { width: 520, height: 700, autoHideMenuBar: true, webPreferences: { partition, contextIsolation: true, sandbox: true } } };
      }
      if (/^https?:/.test(url)) shell.openExternal(url);
      return { action: 'deny' };
    });
    // Google refuses sign-in inside apps on purpose ("This browser or app may not be secure").
    // When that page shows, close the window and explain the other ways in.
    wc.on('did-navigate', (e, url) => {
      if (!/accounts\.google\.com\/.*rejected/.test(url)) return;
      const l = this.logins.get(agent.id);
      if (l && !l.win.isDestroyed()) l.win.close();
      wc.loadURL(site.home).catch(() => {});
      this.onRejected(agent.id);
    });
    wc.on('dom-ready', () => {
      wc.executeJavaScript(`${PAGE_LIB}; window.__hive.watch(${JSON.stringify(site)}, ${JSON.stringify(SENT_TAG)}); true`).catch(() => {});
    });
    wc.on('console-message', (e, level, message) => {
      const m = typeof message === 'string' ? message : e && e.message;
      if (m === SENT_TAG && !this.runs.has(agent.id)) this.onPrompt(agent.id);
    });
    wc.loadURL(site.home).catch(() => {});
    v = { view, site, agentId: agent.id };
    this.views.set(agent.id, v);
    this.park(v);
    return v;
  }

  // Keep the hidden page in the main window but far off screen, so the site still thinks it is
  // visible and keeps drawing and streaming. Nobody sees it.
  park(v) {
    const win = this.getWin();
    if (!win || win.isDestroyed() || v.view.webContents.isDestroyed() || this.views.get(v.agentId) !== v) return;
    try {
      win.contentView.addChildView(v.view, 0);
      v.view.setBounds({ x: -6000, y: 0, width: 1200, height: 900 });
    } catch {}
  }

  async exec(wc, code) {
    return wc.executeJavaScript(`${PAGE_LIB}; (${code})`, true);
  }

  // Read the page: is the message box there, and is someone signed in?
  async look(agent, waitMs = 0) {
    const v = this.get(agent);
    const wc = v.view.webContents;
    const S = JSON.stringify(v.site);
    await this.waitLoaded(wc);
    const end = Date.now() + waitMs;
    let st = null;
    for (;;) {
      st = await this.exec(wc, `window.__hive.state(${S})`).catch(() => null);
      if ((st && st.hasInput) || v.site.loginRe.test(wc.getURL()) || Date.now() >= end) break;
      await sleep(400);
    }
    const login = v.site.loginRe.test(wc.getURL());
    const r = { ready: !!(st && st.hasInput) && !login, guest: !!(st && st.signIn), url: wc.getURL() };
    this.signed[agent.id] = r.ready && !r.guest;
    return r;
  }

  async check(agent) {
    const site = this.siteOf(agent);
    const r = await this.look(agent, 20000);
    if (!r.ready) return { ok: false, text: `Not signed in to ${site.name}. Choose Sign in.` };
    if (r.guest) return { ok: true, text: `${site.name} works without sign-in, with the free limits. Choose Sign in to use your plan.` };
    return { ok: true, text: `Signed in to ${site.name}. Ready to chat.` };
  }

  // A small window with the real sign-in page. It is the only time the site is shown.
  // It closes by itself once the account is in. Resolves when the window closes.
  signIn(agent) {
    const open = this.logins.get(agent.id);
    if (open) { if (!open.win.isDestroyed()) { open.win.show(); open.win.focus(); } return open.done; }
    const v = this.get(agent);
    const site = v.site;
    const wc = v.view.webContents;
    const win = new BaseWindow({
      width: 1040, height: 780, minWidth: 420, minHeight: 520,
      title: `Sign in to ${site.name} · ${agent.name}`, autoHideMenuBar: true, backgroundColor: '#15161a',
    });
    const main = this.getWin();
    try { if (main && !main.isDestroyed()) main.contentView.removeChildView(v.view); } catch {}
    win.contentView.addChildView(v.view);
    const fit = () => { const [width, height] = win.getContentSize(); v.view.setBounds({ x: 0, y: 0, width, height }); };
    fit();
    win.on('resize', fit);
    if (!this.runs.has(agent.id) && (!wc.getURL() || site.chatRe.test(wc.getURL()))) wc.loadURL(site.home).catch(() => {});
    // Known to be signed out: close as soon as the account is in.
    let wasOut = this.signed[agent.id] === false ? true : null;
    let busy = false;
    const iv = setInterval(async () => {
      if (busy || win.isDestroyed()) return;
      busy = true;
      try {
        const r = await this.look(agent);
        const inNow = r.ready && !r.guest;
        if (wasOut === null) wasOut = !inNow;
        else if (inNow && wasOut) {
          wasOut = false;
          this.onSignedIn(agent.id);
          setTimeout(() => { if (!win.isDestroyed()) win.close(); }, 1200);
        }
      } catch {} finally { busy = false; }
    }, 1500);
    let finish;
    const done = new Promise((r) => (finish = r));
    win.on('close', () => {
      clearInterval(iv);
      try { win.contentView.removeChildView(v.view); } catch {}
      this.park(v);
    });
    win.on('closed', () => {
      this.logins.delete(agent.id);
      finish({ signedIn: !!this.signed[agent.id] });
    });
    this.logins.set(agent.id, { win, done });
    return done;
  }

  // Open a chat (or the site) in the normal browser.
  openExternal(agent, url) {
    const site = this.siteOf(agent);
    shell.openExternal(url && site.chatRe.test(url) ? url : site.home);
    return { ok: true };
  }

  forget(agentId) {
    const v = this.views.get(agentId);
    const l = this.logins.get(agentId);
    if (l && !l.win.isDestroyed()) l.win.close();
    const main = this.getWin();
    try { if (v && main && !main.isDestroyed()) main.contentView.removeChildView(v.view); } catch {}
    if (v && !v.view.webContents.isDestroyed()) v.view.webContents.close();
    this.views.delete(agentId);
  }

  async signOut(agent) {
    this.forget(agent.id);
    await session.fromPartition(`persist:web-${agent.id}`).clearStorageData();
    return { ok: true };
  }

  stop(agentId) {
    const r = this.runs.get(agentId);
    if (r) r.stopped = true;
  }

  async waitLoaded(wc, ms = 30000) {
    const end = Date.now() + ms;
    while (wc.isLoading() && Date.now() < end) await sleep(200);
  }

  // One chat turn: open the right conversation, type the prompt, send, and follow the reply.
  async run(agent, { prompt, resumeUrl, onText = () => {}, onStatus = () => {} }) {
    const v = this.get(agent);
    const site = v.site;
    const wc = v.view.webContents;
    const S = JSON.stringify(site);
    const job = { stopped: false };
    this.runs.set(agent.id, job);
    try {
      const target = resumeUrl && site.chatRe.test(resumeUrl) ? resumeUrl : site.home;
      const here = wc.getURL();
      if (here !== target && !(target === site.home && !site.chatRe.test(here) && here.startsWith(new URL(site.home).origin))) {
        onStatus(`opening ${site.name}…`);
        await wc.loadURL(target).catch(() => {});
      }
      await this.waitLoaded(wc);
      // Wait for the message box (pages load in steps).
      const ready = async (ms) => {
        const end = Date.now() + ms;
        let st = null;
        for (;;) {
          st = await this.exec(wc, `window.__hive.state(${S})`).catch(() => null);
          if ((st && st.hasInput) || site.loginRe.test(wc.getURL()) || Date.now() >= end || job.stopped) break;
          await sleep(400);
        }
        return st && st.hasInput && !site.loginRe.test(wc.getURL()) ? st : null;
      };
      let st = await ready(25000);
      if (!st && !job.stopped) {
        // Not signed in: show the sign-in window, wait for it, then carry on with the same prompt.
        this.signed[agent.id] = false;
        onStatus(`sign in to ${site.name} in the window that opened…`);
        await this.signIn(agent);
        if (job.stopped) return { error: 'Stopped by you.' };
        await wc.loadURL(target).catch(() => {});
        await this.waitLoaded(wc);
        st = await ready(25000);
      }
      if (!st) {
        this.signed[agent.id] = false;
        return { error: `Not signed in to ${site.name}. Choose Sign in on ${agent.name}, then send again.` };
      }
      if (job.stopped) return { error: 'Stopped by you.' };
      const before = st.count;
      await this.exec(wc, `(window.__hiveAuto = true, window.__hive.focus(${S}))`);
      await wc.insertText(prompt);
      await sleep(350);
      let sent = await this.exec(wc, `window.__hive.send(${S})`).catch(() => false);
      if (!sent) {
        wc.sendInputEvent({ type: 'keyDown', keyCode: 'Return' });
        wc.sendInputEvent({ type: 'char', keyCode: '\r' });
        wc.sendInputEvent({ type: 'keyUp', keyCode: 'Return' });
        sent = true;
      }
      onStatus('waiting for the reply…');
      const sentAt = Date.now();
      // Follow the reply until it stops changing and the stop button is gone.
      let last = '';
      let same = 0;
      let seen = false;
      const deadline = Date.now() + 15 * 60 * 1000;
      while (Date.now() < deadline) {
        await sleep(700);
        if (job.stopped) {
          await this.exec(wc, `window.__hive.stop(${S})`).catch(() => {});
          return { text: last, url: wc.getURL(), sent: true, error: 'Stopped by you.' };
        }
        const s = await this.exec(wc, `window.__hive.state(${S})`).catch(() => null);
        if (!s) continue;
        if (s.count > before) seen = true;
        if (seen && s.text !== last) { last = s.text; same = 0; onText(last); } else same++;
        const lim = LIMIT_RE.exec(seen ? s.text.slice(0, 600) : '') || LIMIT_RE.exec(s.alerts || '');
        if (lim && !s.busy && same >= 2) {
          const msg = (seen ? s.text : s.alerts).split('\n').find((l) => LIMIT_RE.test(l)) || lim[0];
          return { text: seen ? last : '', url: wc.getURL(), sent: true, limited: `${site.name}: ${msg.trim().slice(0, 240)}` };
        }
        if (seen && !s.busy && same >= 3 && last) break;
        if (!seen && !s.busy && Date.now() - sentAt > 120000) break;
      }
      if (!seen) return { url: wc.getURL(), sent: true, error: `${site.name} did not answer. Try again, or open this chat in your browser.` };
      return { text: last, url: wc.getURL(), sent: true };
    } finally {
      this.runs.delete(agent.id);
      wc.executeJavaScript('window.__hiveAuto = false').catch(() => {});
    }
  }
}

module.exports = { WebApps, SITES, LIMIT_RE, chromeUA };
