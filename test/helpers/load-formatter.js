// 在一个 vm context 里按侧边栏的顺序跑 highlight.min.js、formatter.js，
// 和 popup.html 的 <script> 一样共享全局（含顶层 const S）。
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const POPUP = path.join(__dirname, '..', '..', 'chrome-extension', 'popup');

function loadFormatter() {
  const ctx = vm.createContext({ console });
  for (const f of ['highlight.min.js', 'formatter.js']) {
    new vm.Script(fs.readFileSync(path.join(POPUP, f), 'utf8'), { filename: f }).runInContext(ctx);
  }
  return ctx;
}

module.exports = { loadFormatter, POPUP };
