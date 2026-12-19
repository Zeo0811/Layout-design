// 侧边栏全流程：真实 popup.html + 全部脚本，点转换、复制，剪贴板内容必须与基准快照一致。
const test = require('node:test');
const assert = require('node:assert');
const { runPopup, FIXTURES, read, loadFixture, crossingOpts, crossingRecoOpts } = require('./helpers/popup-harness');

for (const name of FIXTURES) {
  test(`侧边栏 · 十字路口 · ${name}`, async () => {
    const r = await runPopup(crossingOpts(name));
    try {
      assert.strictEqual(r.copyHtml, read(`popup/${name}.copy.html`));
      assert.deepStrictEqual(r.segmentHtml, JSON.parse(read(`popup/${name}.segments.json`)));
    } finally { r.window.close(); }
  });
}

test('侧边栏 · 十字路口 · 勾选推荐阅读', async () => {
  const r = await runPopup(crossingRecoOpts());
  try {
    assert.strictEqual(r.copyHtml, read('popup/doc-notion.copy-reco.html'));
  } finally { r.window.close(); }
});

for (const old of ['__green__', '晚点0312']) {
  test(`存着已删模板「${old}」的老用户回到十字路口专用`, async () => {
    const r = await runPopup({ ...crossingOpts('doc-notion'), storage: { activeTemplate: old, layoutTemplates: [{ name: old }], wechat_selections: [{ x: 1 }] } });
    assert.strictEqual(r.templateValue, '');
    assert.strictEqual(r.storage.activeTemplate, '');
    assert.ok(!('layoutTemplates' in r.storage));
    assert.ok(!('wechat_selections' in r.storage));
    assert.strictEqual(r.copyHtml, read('popup/doc-notion.copy.html'));
    r.window.close();
  });
}

test('公众号文章页显示不支持', async () => {
  const r = await runPopup({ url: 'https://mp.weixin.qq.com/s/abc', parsed: null, waitFor: 'badge' });
  assert.strictEqual(r.badgeText, '不支持');
  r.window.close();
});

// ── 周哈里：模板列表和排版都走 zeooo.cc ──
const TPL = { '/api/templates': () => ({ json: { ok: true, templates: [
  { id: 'crossing', name: '十字路口专用', defaultForAccounts: [] },
  { id: 'zhouhali', name: '周哈里', defaultForAccounts: ['周哈里'] }] } }) };
// 假 /api/format：把收到的图片地址原样写进 html，好验证占位符换回来了
const FORMAT_ECHO = { '/api/format': body => {
  const srcs = []; (function walk(bs) { for (const b of bs || []) { if (!b) continue;
    if (b.type === 'image') srcs.push(b.url); walk(b.children); (b.columns || []).forEach(walk); (b.items || []).forEach(i => walk(i.children)); } })(body.parsed.blocks);
  const html = `<section data-t="zh">${srcs.map(s => `<img src="${s}">`).join('')}</section>`;
  return { json: { ok: true, html, segments: [html] } };
} };

test('下拉：十字路口专用 + 服务器模板', async () => {
  const r = await runPopup({ ...crossingOpts('doc-notion'), routes: { ...crossingOpts('doc-notion').routes, ...TPL } });
  assert.deepStrictEqual(r.templateOptions, [{ value: '', label: '十字路口专用' }, { value: 'zhouhali', label: '周哈里' }]);
  assert.strictEqual(r.copyHtml, read('popup/doc-notion.copy.html'));
  r.window.close();
});
test('模板列表不可用时仍有周哈里，十字路口默认不变', async () => {
  const r = await runPopup(crossingOpts('doc-notion'));
  assert.deepStrictEqual(r.templateOptions, [{ value: '', label: '十字路口专用' }, { value: 'zhouhali', label: '周哈里' }]);
  assert.strictEqual(r.templateValue, '');
  r.window.close();
});
test('周哈里：发服务器排版，不传 base64，不要推荐和文末', async () => {
  const r = await runPopup({ url: 'https://www.notion.so/x', parsed: loadFixture('doc-notion'),
    storage: { activeTemplate: 'zhouhali' }, routes: { ...TPL, ...FORMAT_ECHO } });
  assert.strictEqual(r.templateValue, 'zhouhali');
  const fmt = r.fetchLog.filter(f => f.url.endsWith('/api/format'));
  assert.strictEqual(fmt.length, 1);
  assert.strictEqual(fmt[0].body.template, 'zhouhali');
  assert.ok(!JSON.stringify(fmt[0].body).includes('data:image') && JSON.stringify(fmt[0].body).includes('zhimg://0'));
  assert.ok(r.copyHtml.startsWith('<section data-t="zh">') && r.copyHtml.includes('data:image/png;base64,') && !r.copyHtml.includes('zhimg://'));
  for (const p of ['/api/recommend', '/api/recommend-html', '/api/tail-block', '/api/accounts'])
    assert.ok(!r.fetchLog.some(f => f.url.endsWith(p)), p);
  assert.strictEqual(r.recoVisible, false);
  assert.strictEqual(r.copyDisabled, false);
  r.window.close();
});
for (const [label, route] of [['连不上', { '/api/format': () => { throw new Error('offline'); } }],
                              ['服务器报错', { '/api/format': () => ({ status: 400, json: { ok: false, error: '坏了' } }) }]]) {
  test(`周哈里 · ${label}：明确报错，不给十字路口结果`, async () => {
    const r = await runPopup({ url: 'https://www.notion.so/x', parsed: loadFixture('doc-notion'),
      storage: { activeTemplate: 'zhouhali' }, routes: { ...TPL, ...route } });
    assert.ok(r.statusText.includes('周哈里模板需要连接 zeooo.cc'), r.statusText);
    assert.strictEqual(r.copyDisabled, true);
    assert.strictEqual(r.copyHtml, undefined);
    r.window.close();
  });
}
test('转换后切换模板：不重新解析，切回十字路口和直接转换一致', async () => {
  const base = crossingOpts('doc-notion');
  const r = await runPopup({ ...base, routes: { ...base.routes, ...TPL, ...FORMAT_ECHO },
    actions: [{ type: 'selectTemplate', value: 'zhouhali' }, { type: 'selectTemplate', value: '' }] });
  assert.strictEqual(r.parseCalls, 1);
  assert.strictEqual(r.fetchLog.filter(f => f.url.endsWith('/api/format')).length, 1);
  assert.strictEqual(r.copyHtml, read('popup/doc-notion.copy.html'));
  r.window.close();
});


test('打开面板时两项已就绪，无需网络或 storage', () => {
  const { JSDOM } = require('jsdom');
  const dom = new JSDOM(require('node:fs').readFileSync(require('node:path').join(__dirname, '../chrome-extension/popup/popup.html'), 'utf8'));
  try {
    assert.deepStrictEqual([...dom.window.document.querySelectorAll('#templateSelect option')].map(o => [o.value, o.textContent]), [['', '十字路口专用'], ['zhouhali', '周哈里']]);
  } finally { dom.window.close(); }
});

for (const [title, handler] of [
  ['断网', () => { throw new Error('offline'); }],
  ['权限异常', () => ({status:401, json:{ok:false}})],
  ['为空', () => ({json:{ok:true,templates:[]}})],
]) {
  test('列表' + title + '时保留上次选择，周哈里仍可独立排版', async () => {
    const r = await runPopup({ ...crossingOpts('doc-feishu-real'), storage:{activeTemplate:'zhouhali'},
      routes:{'/api/templates':handler,...FORMAT_ECHO} });
    try {
      assert.strictEqual(r.templateValue, 'zhouhali');
      assert.strictEqual(r.storage.activeTemplate, 'zhouhali');
      assert.strictEqual(r.fetchLog.filter(f => f.url.endsWith('/api/format')).length, 1);
      assert.strictEqual((r.copyHtml.match(/<img /g) || []).length, 28);
    } finally { r.window.close(); }
  });
}

test('列表慢时先完成周哈里转换，延迟返回只补充新选项', async () => {
  const order = [];
  const r = await runPopup({ ...crossingOpts('doc-feishu'),storage:{activeTemplate:'zhouhali'},
    skipListWait: true,
    routes:{'/api/templates':async () => {
      await new Promise(res => setTimeout(res,180));order.push('list');
      return {json:{ok:true,templates:[{id:'crossing'}, {id:'zhouhali',name:'周哈里'}, {id:'new',name:'新模板'}, {id:'new',name:'新模板'}]}};
    },'/api/format':body=>{order.push('format');return FORMAT_ECHO['/api/format'](body);}} });
  try {
    assert.deepStrictEqual(order,['format','list']);
    assert.strictEqual(r.templateValue,'zhouhali');
    assert.deepStrictEqual(r.templateOptions.map(o=>o.value),['','zhouhali','new']);
    assert.ok(r.copyHtml.includes('data-t="zh"'));
  } finally { r.window.close(); }
});

test('打开面板后立即手选周哈里，延迟返回的模板列表不覆盖它', async () => {
  let release;
  const delayed = new Promise(resolve => { release = resolve; });
  const r = await runPopup({ ...crossingOpts('doc-feishu'), waitFor: 'badge', skipListWait: true,
    routes: { '/api/templates': () => delayed } });
  try {
    const select = r.window.document.getElementById('templateSelect');
    select.value = 'zhouhali';
    select.dispatchEvent(new r.window.Event('change', { bubbles: true }));
    const done = new Promise(resolve => {
      const obs = new r.window.MutationObserver(() => { obs.disconnect(); resolve(); });
      obs.observe(select, { childList: true });
    });
    release({ json: { ok: true, templates: [{id:'new',name:'新模板'}] } });
    await done;
    assert.strictEqual(select.value, 'zhouhali');
    assert.strictEqual(r.storage.activeTemplate, 'zhouhali');
  } finally { r.window.close(); }
});
