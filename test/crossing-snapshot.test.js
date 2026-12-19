// 插件十字路口排版零变化守卫：formatToWechat 和三种分段输出必须与基准快照逐字节一致。
// 快照由 test/snapshots/record.js 在未改动的插件代码上录制，不得为了让测试通过而重录。
const test = require('node:test');
const assert = require('node:assert');
const { loadFormatter } = require('./helpers/load-formatter');
const { FIXTURES, loadFixture, read } = require('./helpers/popup-harness');

const ctx = loadFormatter();

for (const name of FIXTURES) {
  test(`插件十字路口快照 · ${name} · 正文`, () => {
    assert.strictEqual(ctx.formatToWechat(loadFixture(name)), read(`crossing/${name}.format.html`));
  });
  test(`插件十字路口快照 · ${name} · 分段 2/3/4`, () => {
    const want = JSON.parse(read(`crossing/${name}.split.json`));
    for (const n of [2, 3, 4]) {
      // vm 里建的数组原型不同，先拷进主 realm 再比
      assert.deepStrictEqual(Array.from(ctx.splitFormatToWechat(loadFixture(name), n)), want[n], `分 ${n} 段`);
    }
  });
}
