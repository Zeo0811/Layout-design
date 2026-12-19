// 侧边栏全流程假环境：jsdom 载入真实 popup.html 和它引用的全部脚本，
// chrome.*、fetch、剪贴板换成假的，点「一键转换」→ 复制，拿到真正会进剪贴板的 HTML。
//
// 约定（后续任务只能加，不能改）：
// - routes 的键是 https://zeooo.cc 下的路径，值是 (body, req) => ({ status = 200, json })，抛错 = 网络不通；
//   没列出的 URL 一律 reject（模拟连不上）。
// - actions：{ type: 'pickReco', ids } 勾选并确认推荐；{ type: 'selectTemplate', value } 切换模板下拉。
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM, VirtualConsole } = require('jsdom');
const { POPUP } = require('./load-formatter');

const RECO_ORIGIN = 'https://zeooo.cc';
const ROOT = path.join(__dirname, '..');
const FIXTURES = ['doc-notion', 'doc-feishu', 'doc-feishu-real'];

const clone = (o) => (o === undefined ? undefined : JSON.parse(JSON.stringify(o)));
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

function loadFixture(name) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, 'fixtures', `${name}.json`), 'utf8'));
}

function read(rel) {
  return fs.readFileSync(path.join(ROOT, 'snapshots', rel), 'utf8');
}

function urlFor(name) {
  return name.includes('feishu') ? 'https://x.feishu.cn/docx/abc' : 'https://www.notion.so/x';
}

const TAIL_HTML = '<section data-t="tail">TAIL</section>';

function crossingRoutes() {
  return {
    '/api/accounts': () => ({ json: { ok: true, accounts: [{ name: '十字路口Crossing' }] } }),
    '/api/recommend': () => ({ json: { ok: true, candidates: [] } }),
    '/api/tail-block': () => ({ json: { ok: true, html: TAIL_HTML } }),
  };
}

function crossingOpts(name) {
  return { url: urlFor(name), parsed: loadFixture(name), routes: crossingRoutes() };
}

function crossingRecoOpts() {
  return {
    url: urlFor('doc-notion'),
    parsed: loadFixture('doc-notion'),
    routes: {
      ...crossingRoutes(),
      '/api/recommend': () => ({
        json: { ok: true, candidates: [{ id: 7, title: '旧文', thumbUrl: '', sharedEntities: ['AI'] }] },
      }),
      '/api/recommend-html': () => ({
        json: { ok: true, html: '<section data-t="reco">RECO</section>' + TAIL_HTML, count: 1, skipped: 0 },
      }),
    },
    actions: [{ type: 'pickReco', ids: [7] }],
  };
}

function scriptOrder(html) {
  return [...html.matchAll(/<script\s+src="([^"]+)"\s*><\/script>/g)].map((m) => m[1]);
}

// waitFor: 'badge' 时只等页面检测完就返回，不点转换（用来看不支持的页面）
async function runPopup({ url, parsed, storage = {}, routes = {}, actions = [], waitFor: waitMode, skipListWait = false, feishuImages = {} }) {
  const html = fs.readFileSync(path.join(POPUP, 'popup.html'), 'utf8');
  const consoleLog = [];
  const virtualConsole = new VirtualConsole();
  for (const level of ['log', 'info', 'warn', 'error']) {
    virtualConsole.on(level, (...args) => consoleLog.push({ level, text: args.map(String).join(' ') }));
  }
  virtualConsole.on('jsdomError', (e) => consoleLog.push({ level: 'jsdomError', text: String(e && (e.stack || e.message || e)) }));

  const dom = new JSDOM(html, {
    url: 'chrome-extension://test/popup/popup.html',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
    virtualConsole,
  });
  const window = dom.window;
  const document = window.document;

  // ── 假 chrome.* ──
  const store = clone(storage) || {};
  let parseCalls = 0;
  const pageType = url.includes('feishu.cn') || url.includes('larksuite.com') ? 'feishu' : 'notion';
  const later = (fn) => setTimeout(fn, 0);

  function pick(keys) {
    if (keys == null) return clone(store);
    if (typeof keys === 'string') keys = [keys];
    if (Array.isArray(keys)) {
      const out = {};
      for (const k of keys) if (k in store) out[k] = clone(store[k]);
      return out;
    }
    const out = {};
    for (const [k, def] of Object.entries(keys)) out[k] = k in store ? clone(store[k]) : def;
    return out;
  }
  const withCb = (value, cb) => {
    if (typeof cb === 'function') later(() => cb(value));
    return Promise.resolve(value);
  };

  const noopEvent = { addListener() {}, removeListener() {} };
  const manifest = JSON.parse(fs.readFileSync(path.join(POPUP, '..', 'manifest.json'), 'utf8'));

  window.chrome = {
    runtime: {
      lastError: undefined,
      getURL: (p) => `chrome-extension://test/${p}`,
      getManifest: () => clone(manifest),
      onMessage: noopEvent,
      sendMessage(msg, cb) {
        let resp;
        if (msg && msg.action === 'fetchImageAsBase64') {
          resp = { success: true, url: msg.url, data: 'data:image/png;base64,' + Buffer.from(msg.url).toString('base64') };
        } else if (msg && msg.action === 'setActiveTemplate') {
          store.activeTemplate = msg.name;
          resp = { success: true };
        } else {
          resp = { success: true };
        }
        return withCb(resp, cb);
      },
    },
    tabs: {
      onActivated: noopEvent,
      onUpdated: noopEvent,
      query: (_q, cb) => withCb([{ id: 1, url }], cb),
      sendMessage(_tabId, msg, cb) {
        let resp;
        if (msg && msg.action === 'ping') resp = { ok: true, pageType };
        else if (msg && msg.action === 'parse') { parseCalls++; resp = { success: true, data: clone(parsed) }; }
        else if (msg && msg.action === 'readFeishuImage') {
          resp = { success: !!feishuImages[msg.id], data: feishuImages[msg.id] };
        } else resp = { success: true };
        return withCb(resp, cb);
      },
    },
    storage: {
      onChanged: noopEvent,
      local: {
        get: (keys, cb) => withCb(pick(keys), cb),
        set(obj, cb) { Object.assign(store, clone(obj)); return withCb(undefined, cb); },
        remove(keys, cb) {
          for (const k of [].concat(keys)) delete store[k];
          return withCb(undefined, cb);
        },
      },
    },
    scripting: { executeScript: async () => [{ result: {} }] },
  };

  // ── 假 fetch ──
  const fetchLog = [];
  let pending = 0;
  window.fetch = async (input, opts = {}) => {
    const reqUrl = String(input);
    let body = opts.body;
    if (typeof body === 'string') { try { body = JSON.parse(body); } catch (_) {} }
    const method = (opts.method || 'GET').toUpperCase();
    fetchLog.push({ url: reqUrl, method, body: clone(body) });
    pending++;
    try {
      await tick();
      if (!reqUrl.startsWith(RECO_ORIGIN + '/')) throw new window.TypeError('Failed to fetch');
      const p = reqUrl.slice(RECO_ORIGIN.length).split('?')[0];
      const handler = routes[p];
      if (!handler) throw new window.TypeError('Failed to fetch');
      const { status = 200, json } = await handler(clone(body), { url: reqUrl, method, headers: opts.headers || {} });
      return {
        ok: status >= 200 && status < 300,
        status,
        json: async () => clone(json),
        text: async () => JSON.stringify(json),
      };
    } finally {
      pending--;
    }
  };

  // ── 假剪贴板 ──
  let copyHtml;
  const segmentHtml = [];
  let clipTarget = null;
  window.Blob = class FakeBlob {
    constructor(parts = [], opts = {}) { this._text = parts.join(''); this.type = opts.type || ''; }
  };
  window.ClipboardItem = class FakeClipboardItem {
    constructor(items) { this.items = items; }
  };
  Object.defineProperty(window.navigator, 'clipboard', {
    configurable: true,
    value: {
      async write(items) {
        const htmlPart = items[0].items['text/html']._text;
        if (clipTarget === 'full') copyHtml = htmlPart;
        else if (typeof clipTarget === 'number') segmentHtml[clipTarget] = htmlPart;
      },
    },
  });

  // ── 按 popup.html 的顺序跑脚本（vm.Script 让顶层 const 在脚本间共享，和 <script> 一致） ──
  const vmCtx = dom.getInternalVMContext();
  for (const src of scriptOrder(html)) {
    new vm.Script(fs.readFileSync(path.join(POPUP, src), 'utf8'), { filename: src }).runInContext(vmCtx);
  }

  const $ = (id) => document.getElementById(id);
  const statusText = () => $('statusText').textContent;
  const isError = () => $('statusBar').className.includes('status-bar--error');
  const copyReady = () => !$('copyBtn').disabled;
  const hasRecoCandidates = () => $('recoList').querySelectorAll('.reco-check').length > 0;

  async function waitFor(cond, label, ms = 5000) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (cond()) return;
      await tick(5);
    }
    throw new Error(`等待超时：${label}；状态栏：${statusText()}；console：${JSON.stringify(consoleLog.slice(-5))}`);
  }
  const settled = (cond) => () => pending === 0 && cond();

  // 1. 等页面检测完、启动请求都结束
  await waitFor(() => (skipListWait || pending === 0) && $('badge').textContent !== '检测中...', '页面检测');
  if (waitMode === 'badge') return result();

  // 2. 一键转换
  $('convertBtn').click();
  await waitFor(settled(() => copyReady() || isError() || hasRecoCandidates()), '转换完成');

  // 3. 后续操作
  for (const a of actions) {
    if (a.type === 'pickReco') {
      for (const box of $('recoList').querySelectorAll('.reco-check')) {
        box.checked = a.ids.includes(Number(box.value));
      }
      $('recoConfirmBtn').click();
    } else if (a.type === 'selectTemplate') {
      const sel = $('templateSelect');
      sel.value = a.value;
      sel.dispatchEvent(new window.Event('change', { bubbles: true }));
    } else {
      throw new Error('未知 action：' + a.type);
    }
    await tick();
    await waitFor(settled(() => copyReady() || isError()), `action ${a.type}`);
  }

  // 4. 复制：整篇 + 逐段
  if (!isError() && copyReady()) {
    clipTarget = 'full';
    $('copyBtn').click();
    await waitFor(() => copyHtml !== undefined, '完整复制');
    const segBtns = [...$('segmentBtns').querySelectorAll('button')];
    for (let i = 0; i < segBtns.length; i++) {
      clipTarget = i;
      segBtns[i].click();
      await waitFor(() => segmentHtml[i] !== undefined, `第${i + 1}段复制`);
    }
    clipTarget = null;
  }

  return result();

  function result() {
    const sel = $('templateSelect');
    return {
      copyHtml,
      segmentHtml,
      fetchLog,
      parseCalls,
      statusText: statusText(),
      badgeText: $('badge').textContent,
      templateOptions: [...sel.options].map((o) => ({ value: o.value, label: o.textContent })),
      templateValue: sel.value,
      copyDisabled: $('copyBtn').disabled,
      recoVisible: !$('recoPanel').classList.contains('hidden'),
      storage: store,
      consoleLog,
      window,
    };
  }
}

module.exports = { runPopup, FIXTURES, loadFixture, read, crossingOpts, crossingRecoOpts, urlFor, TAIL_HTML };
