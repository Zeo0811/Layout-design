// Content Script 主入口
// 注入到 Notion / 飞书 页面，监听来自 popup 的消息
// 飞书先在当前屏暂存图片，侧边栏再逐张读取，避免整篇图文超出 Chrome 单条消息大小。

(function () {
  'use strict';

  const feishuImages = new Map();

  async function captureFeishuImage(block) {
    const url = new URL(block.url, location.href);
    // 只为飞书内的图片使用文档已有的访客会话，其他站点仍由背景脚本处理。
    if (url.protocol !== 'blob:' && url.protocol !== 'data:' &&
        !(url.protocol === 'https:' && /(^|\.)(feishu\.cn|larksuite\.com)$/i.test(url.hostname))) return block;
    const res = await fetch(url.href, { credentials: 'include', signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error('飞书图片读取失败');
    const blob = await res.blob();
    if (!blob.size || !blob.type.startsWith('image/')) throw new Error('图片内容无效');
    const id = crypto.randomUUID();
    feishuImages.set(id, blob);
    // 面板中途关闭时也能回收未取回的图片。
    setTimeout(() => feishuImages.delete(id), 180000);
    return { type: 'image', caption: block.caption, _feishuImage: id };
  }

  function detectPageType() {
    const url = window.location.href;
    // 飞书域名固定，先判；否则 URL 里凑巧带 notion 的飞书文档会被认成 Notion
    if (url.includes('feishu.cn') || url.includes('larksuite.com')) return 'feishu';
    // Notion 支持自建域/企业域：整个 URL 里出现 notion 即视为 Notion 页面
    if (url.includes('notion')) return 'notion';
    return 'unknown';
  }

  chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action === 'ping') {
      sendResponse({ status: 'ok', pageType: detectPageType(), url: window.location.href });
      return true;
    }

    if (request.action === 'readFeishuImage') {
      const blob = feishuImages.get(request.id);
      if (!blob) { sendResponse({success:false}); return true; }
      feishuImages.delete(request.id);
      const reader = new FileReader();
      reader.onload = () => sendResponse({success:true, data:reader.result});
      reader.onerror = () => sendResponse({success:false});
      reader.readAsDataURL(blob);
      return true;
    }

    if (request.action === 'parse') {
      const pageType = detectPageType();
      const run = async () => {
        if (pageType === 'notion') {
          return collectNotionPage();
        } else if (pageType === 'feishu') {
          const title = getFeishuTitle();
          const { blocks, links } = await scrollAndCollect(captureFeishuImage);
          if (!blocks.length) throw new Error('无法找到飞书文档内容，请确保页面已完全加载后重试');
          return { type: 'feishu', title, blocks, links };
        } else {
          throw new Error('当前页面不是 Notion 或飞书文档，请在文章页面使用本插件');
        }
      };
      run().then(result => sendResponse({ success: true, data: result, pageType }))
           .catch(err  => sendResponse({ success: false, error: err.message }));
      return true;
    }

    return true;
  });
})();
