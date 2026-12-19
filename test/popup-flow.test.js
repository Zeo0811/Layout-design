// 侧边栏全流程：真实 popup.html + 全部脚本，点转换、复制，剪贴板内容必须与基准快照一致。
const test = require('node:test');
const assert = require('node:assert');
const { runPopup, FIXTURES, read, crossingOpts, crossingRecoOpts } = require('./helpers/popup-harness');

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
