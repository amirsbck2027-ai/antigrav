// Gemini and ChatGPT web chats inside Hivemind.
// Each web account gets its own browser session (cookies kept on disk), so two Google or two
// OpenAI accounts never mix. The same page is shown on the Web apps screen and is also typed
// into by Hivemind when that account gets a chat turn or a team task.
// Sites change their pages often. All selectors live in SITES so they are easy to fix.

const { WebContentsView, session, shell } = require('electron');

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
  constructor({ getWin, getAgents, onPrompt }) {
    this.getWin = getWin;
    this.getAgents = getAgents;
    this.onPrompt = onPrompt || (() => {});
    this.views = new Map(); // agentId -> { view, site, agent }
    this.shown = null;
    this.runs = new Map(); // agentId -> { stop }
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
    wc.on('dom-ready', () => {
      wc.executeJavaScript(`${PAGE_LIB}; window.__hive.watch(${JSON.stringify(site)}, ${JSON.stringify(SENT_TAG)}); true`).catch(() => {});
    });
    wc.on('console-message', (e, level, message) => {
      const m = typeof message === 'string' ? message : e && e.message;
      if (m === SENT_TAG && !this.runs.has(agent.id)) this.onPrompt(agent.id);
    });
    const sendNav = () => this.navState(agent.id);
    wc.on('did-navigate', sendNav);
    wc.on('did-navigate-in-page', sendNav);
    wc.on('page-title-updated', sendNav);
    wc.loadURL(site.home).catch(() => {});
    v = { view, site, agentId: agent.id };
    this.views.set(agent.id, v);
    return v;
  }

  navState(id) {
    const v = this.views.get(id);
    if (!v || v.view.webContents.isDestroyed()) return null;
    const wc = v.view.webContents;
    const s = { id, url: wc.getURL(), title: wc.getTitle(), canBack: wc.navigationHistory ? wc.navigationHistory.canGoBack() : wc.canGoBack(), canForward: wc.navigationHistory ? wc.navigationHistory.canGoForward() : wc.canGoForward(), loading: wc.isLoading() };
    if (this.onNav) this.onNav(s);
    return s;
  }

  // ---------- showing the page on the Web apps screen ----------
  show(agent, bounds) {
    const win = this.getWin();
    if (!win || win.isDestroyed()) return;
    const v = this.get(agent);
    if (this.shown && this.shown !== agent.id) this.hide();
    const r = { x: Math.round(bounds.x), y: Math.round(bounds.y), width: Math.max(1, Math.round(bounds.width)), height: Math.max(1, Math.round(bounds.height)) };
    if (this.shown !== agent.id) win.contentView.addChildView(v.view);
    v.view.setBounds(r);
    this.shown = agent.id;
    return this.navState(agent.id);
  }

  hide() {
    const win = this.getWin();
    const v = this.shown && this.views.get(this.shown);
    if (v && win && !win.isDestroyed()) { try { win.contentView.removeChildView(v.view); } catch {} }
    this.shown = null;
  }

  nav(agent, action, url) {
    const v = this.get(agent);
    const wc = v.view.webContents;
    const h = wc.navigationHistory || wc;
    if (action === 'back' && h.canGoBack()) h.goBack();
    else if (action === 'forward' && h.canGoForward()) h.goForward();
    else if (action === 'reload') wc.reload();
    else if (action === 'home') wc.loadURL(v.site.home).catch(() => {});
    else if (action === 'open' && url) wc.loadURL(url).catch(() => {});
    else if (action === 'external') shell.openExternal(wc.getURL());
    return this.navState(agent.id);
  }

  async exec(wc, code) {
    return wc.executeJavaScript(`${PAGE_LIB}; (${code})`, true);
  }

  // Put text into the page's message box without sending it.
  async paste(agent, text) {
    const v = this.get(agent);
    const wc = v.view.webContents;
    const ok = await this.exec(wc, `window.__hive.focus(${JSON.stringify(v.site)})`).catch(() => false);
    if (!ok) throw new Error(`Could not find the ${v.site.name} message box. Sign in first.`);
    await wc.insertText(text);
    return { ok: true };
  }

  async lastReply(agent) {
    const v = this.get(agent);
    const st = await this.exec(v.view.webContents, `window.__hive.state(${JSON.stringify(v.site)})`).catch(() => null);
    return { text: (st && st.text) || '', url: v.view.webContents.getURL(), title: v.view.webContents.getTitle() };
  }

  forget(agentId) {
    const v = this.views.get(agentId);
    if (this.shown === agentId) this.hide();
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
      let st = null;
      const end = Date.now() + 25000;
      while (Date.now() < end) {
        st = await this.exec(wc, `window.__hive.state(${S})`).catch(() => null);
        if (st && st.hasInput) break;
        if (site.loginRe.test(wc.getURL())) break;
        await sleep(400);
      }
      if (!st || !st.hasInput || site.loginRe.test(wc.getURL())) {
        return { error: `Not signed in to ${site.name}. Open Web apps, pick ${agent.name}, and sign in.` };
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
      if (!seen) return { url: wc.getURL(), sent: true, error: `${site.name} did not answer. Open Web apps to see the page.` };
      return { text: last, url: wc.getURL(), sent: true };
    } finally {
      this.runs.delete(agent.id);
      wc.executeJavaScript('window.__hiveAuto = false').catch(() => {});
      this.navState(agent.id);
    }
  }
}

module.exports = { WebApps, SITES, LIMIT_RE, chromeUA };
