// 清理守卫：十字路口绿、旧模板服务器同步、提取模板功能都已删除，十字路口排版器一字未动。
const test   = require('node:test');
const assert = require('node:assert');
const fs     = require('node:fs');
const path   = require('node:path');
const { execSync } = require('node:child_process');

const EXT = path.join(__dirname, '..', 'chrome-extension');
const src = p => fs.readFileSync(path.join(EXT, p), 'utf8');

test('绿色模板和桥接文件已删除', () => {
  for (const p of ['popup/green-style.js', 'popup/formatter-green.js', 'content/template-bridge.js', 'assets'])
    assert.ok(!fs.existsSync(path.join(EXT, p)), p);
});

test('manifest 不再注入桥接脚本、不再暴露资源目录', () => {
  const m = JSON.parse(src('manifest.json'));
  assert.ok(!JSON.stringify(m.content_scripts).includes('template-bridge'));
  assert.ok(!JSON.stringify(m).includes('railway.app'));
  assert.ok(!('web_accessible_resources' in m));
});

test('侧边栏不再连旧模板服务器、不再有绿色和提取', () => {
  const js = src('popup/popup.js'), html = src('popup/popup.html');
  for (const s of ['layout-design-production', '__green__', 'GREEN_DECOR', 'syncFromServer', 'saveExtractBtn', 'mp.weixin.qq.com', 'selectModeBtn'])
    assert.ok(!js.includes(s), s);
  for (const s of ['syncBtn', 'wechat-panel', 'formatter-green.js', 'green-style.js', '@font-face'])
    assert.ok(!html.includes(s), s);
  assert.ok(!src('background.js').includes('saveTemplates'));
});

test('popup.html 里引用的元素都在、popup.js 用到的 id 都在 popup.html 里', () => {
  const js = src('popup/popup.js'), html = src('popup/popup.html');
  const ids = [...js.matchAll(/getElementById\('([^']+)'\)/g)].map(m => m[1]);
  for (const id of ids) assert.ok(html.includes(`id="${id}"`), id);
});

test('popup/formatter.js 与基准提交逐字节一致', () => {
  const base = execSync('git show origin/main:chrome-extension/popup/formatter.js', { cwd: path.join(__dirname, '..') }).toString();
  assert.strictEqual(src('popup/formatter.js'), base);
});
