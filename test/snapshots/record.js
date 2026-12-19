// 录制插件十字路口基准快照：node test/snapshots/record.js [--force]
// 只在未改动 chrome-extension/ 时录一次；已存在的快照默认拒绝覆盖。
const fs = require('node:fs');
const path = require('node:path');
const { loadFormatter } = require('../helpers/load-formatter');
const { runPopup, FIXTURES, loadFixture, crossingOpts, crossingRecoOpts } = require('../helpers/popup-harness');

const force = process.argv.includes('--force');
const SNAP = __dirname;

(async () => {
  const ctx = loadFormatter();
  const outputs = {};
  for (const name of FIXTURES) {
    outputs[`crossing/${name}.format.html`] = ctx.formatToWechat(loadFixture(name));
    const split = {};
    for (const n of [2, 3, 4]) split[n] = ctx.splitFormatToWechat(loadFixture(name), n);
    outputs[`crossing/${name}.split.json`] = JSON.stringify(split, null, 1) + '\n';

    const r = await runPopup(crossingOpts(name));
    if (r.copyHtml === undefined) throw new Error(`${name} 没有复制出内容：${r.statusText}`);
    outputs[`popup/${name}.copy.html`] = r.copyHtml;
    outputs[`popup/${name}.segments.json`] = JSON.stringify(r.segmentHtml, null, 1) + '\n';
    r.window.close();
  }
  const r = await runPopup(crossingRecoOpts());
  if (r.copyHtml === undefined) throw new Error(`推荐流程没有复制出内容：${r.statusText}`);
  outputs['popup/doc-notion.copy-reco.html'] = r.copyHtml;
  r.window.close();

  const existing = Object.keys(outputs).filter((f) => fs.existsSync(path.join(SNAP, f)));
  if (existing.length && !force) {
    console.error(`快照已存在，拒绝覆盖（加 --force 强制）：${existing.join(', ')}`);
    process.exit(1);
  }
  for (const [file, content] of Object.entries(outputs)) {
    fs.mkdirSync(path.dirname(path.join(SNAP, file)), { recursive: true });
    fs.writeFileSync(path.join(SNAP, file), content);
    console.log(`写入 ${file}（${content.length} 字符）`);
  }
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
