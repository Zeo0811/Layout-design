// Popup 逻辑

(function () {
  'use strict';

  const badge        = document.getElementById('badge');
  const convertBtn   = document.getElementById('convertBtn');
  const copyBtn      = document.getElementById('copyBtn');
  const statusBar    = document.getElementById('statusBar');
  const statusIcon   = document.getElementById('statusIcon');
  const statusText   = document.getElementById('statusText');
  const preview      = document.getElementById('preview');
  const stats        = document.getElementById('stats');
  const imageNote    = document.getElementById('imageNote');
  const imageNoteTxt = document.getElementById('imageNoteText');
  const segmentRow   = document.getElementById('segmentRow');
  const segmentBtns  = document.getElementById('segmentBtns');
  const templateRow     = document.getElementById('template-row');
  const targetRow       = document.getElementById('targetRow');
  const targetWechatBtn = document.getElementById('targetWechat');
  const targetFeishuBtn = document.getElementById('targetFeishu');

  let formattedHtml     = '';
  let formattedSegments = [];
  let currentTab        = null;
  let lastParsedData    = null; // 保存最近一次解析结果，供模板切换时重新渲染
  let outputTarget      = 'wechat'; // 'wechat' | 'feishu'
  let currentPageType   = null;     // 'notion' | 'feishu' | null

  // 快照默认样式（formatter.js 已在此之前执行，S 已定义）
  const DEFAULT_S = Object.assign({}, S);

  // ── 初始化 ────────────────────────────────────────────────────

  // 显示当前版本号
  const manifest = chrome.runtime.getManifest();
  document.getElementById('appSub').textContent =
    `v${manifest.version} · Notion / 飞书 → 微信公众号`;

  // ── 模板选择器 ───────────────────────────────────────────────
  // ''＝十字路口专用：本地排版，代码一行不改。其他模板（如周哈里）由 zeooo.cc 排版。
  const templateSelect = document.getElementById('templateSelect');
  let activeTemplateId = '';
  let userSelected     = false; // 本次手选优先于延迟返回的上次选择
  let remoteSeq        = 0;     // 服务器排版请求序号，只认最新一次的结果

  function templateName(id) {
    return Array.from(templateSelect.options).find(o => o.value === id)?.textContent || id;
  }

  function applyTemplate(id) {
    userSelected = true;
    activeTemplateId = id;
    Object.assign(S, DEFAULT_S);
    delete S.__variant; delete S.__headingMode;
    chrome.runtime.sendMessage({ action: 'setActiveTemplate', name: id });
  }

  // 两个常用选项随 HTML 直接显示。服务器只补充新选项，不重建用户已打开的下拉框。
  // 周哈里的样式仍然由 /api/format 实时提供。
  const hasOption = id => Array.from(templateSelect.options).some(o => o.value === id);
  const extraOptionsReady = Promise.resolve().then(fetchTemplates).then(list => {
    for (const { id, name } of list) {
      if (!hasOption(id)) templateSelect.add(new Option(name, id));
    }
  });

  chrome.storage.local.remove(['layoutTemplates', 'wechat_selections'], () => {});
  const savedTemplateReady = (async () => {
    const saved = await new Promise(r =>
      chrome.storage.local.get('activeTemplate', d => r(d.activeTemplate || ''))
    );
    // 只有本机没有的模板才需要等列表。读取或请求期间手选过就不覆盖。
    if (!userSelected && !hasOption(saved)) await extraOptionsReady;
    if (userSelected) return;
    activeTemplateId = hasOption(saved) ? saved : '';
    templateSelect.value = activeTemplateId;
    if (saved && !activeTemplateId) chrome.storage.local.set({ activeTemplate: '' });
  })();

  async function resolveActiveTemplate() {
    if (!userSelected) await savedTemplateReady;
    return activeTemplateId;
  }

  templateSelect.addEventListener('change', async function () {
    // 推荐卡片正在合成时不换模板，免得卡片拼进别的模板的结果里
    if (recoConfirm.disabled) { this.value = activeTemplateId; return; }
    const id = this.value;
    applyTemplate(id);
    templateSelect.classList.add('applied');
    setTimeout(() => templateSelect.classList.remove('applied'), 1200);

    // 若已有转换结果，立即用新模板重新排版（用缓存的解析结果，不重新解析页面）
    if (!lastParsedData) return;
    if (outputTarget === 'feishu') { rerender(); return; }
    templateSelect.disabled = true;
    try {
      if (id !== '') await reformatRemote();
      else await rerenderCrossing();
    } finally {
      templateSelect.disabled = false;
    }
  });

  // 切回十字路口专用：和直接转换走同一套（本地排版 → 推荐阅读 → 文末板块）
  async function rerenderCrossing() {
    remoteSeq++;   // 丢掉还没回来的服务器排版
    rerender();
    recoResolved = false;
    updateCopyGate();
    await loadRecommendations(lastParsedData);
    updateCopyGate();
    showStatus('success', recoResolved
      ? '已切回十字路口专用 — 可完整复制或分段复制到微信编辑器'
      : '已切回十字路口专用 — 请先选择推荐阅读，再复制');
  }

  // 用缓存的解析结果让 zeooo.cc 重排（切模板、切回微信目标时用）
  async function reformatRemote() {
    hideReco();
    recoResolved = false;
    updateCopyGate();
    showStatus('loading', `正在用「${templateName(activeTemplateId)}」排版...`);
    try {
      await renderRemote(lastParsedData);
    } catch (err) {
      resetPreview();
      updateCopyGate();
      showStatus('error', err.message);
    }
  }

  // ── 输出目标切换 ─────────────────────────────────────────────

  function setOutputTarget(target) {
    const changed = target !== outputTarget;
    outputTarget = target;
    targetWechatBtn.classList.toggle('target-btn--active', target === 'wechat');
    targetFeishuBtn.classList.toggle('target-btn--active', target === 'feishu');
    // 微信模式显示模板选择器，飞书模式隐藏
    templateRow.classList.toggle('hidden', target === 'feishu');
    // 若已有转换结果，立即用新目标重新渲染；微信目标选的是服务器模板时交给 zeooo.cc
    if (lastParsedData) {
      if (target === 'wechat' && activeTemplateId !== '') {
        if (changed) reformatRemote();
      } else {
        rerender();
      }
    }
  }

  function rerender() {
    if (!lastParsedData) return;
    if (outputTarget === 'feishu') {
      formattedHtml = formatToFeishu(lastParsedData);
      formattedSegments = splitFormatToFeishu(lastParsedData,
        segCount(lastParsedData));
    } else {
      formattedHtml = formatToWechat(lastParsedData);
      formattedSegments = splitFormatToWechat(lastParsedData,
        segCount(lastParsedData));
    }
    renderPreview(formattedHtml, lastParsedData);
    renderSegmentButtons(formattedSegments);
  }

  function segCount(data) {
    const blockCount = (data.blocks || []).length;
    return blockCount <= 6 ? 2 : blockCount <= 18 ? 3 : 4;
  }

  targetWechatBtn.addEventListener('click', () => setOutputTarget('wechat'));
  targetFeishuBtn.addEventListener('click', () => setOutputTarget('feishu'));

  async function init() {
    // 每次切换 tab 都先重置按钮状态，避免上一次 disabled 状态残留
    convertBtn.disabled = false;
    setBadge('unknown', '检测中...');
    statusBar.className = 'status-bar status-bar--hidden';

    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      currentTab = tab;

      const url = tab.url || '';
      // 飞书域名固定，先判；Notion 支持自建域/企业域，整个 URL 里出现 notion 即算
      const isFeishu  = url.includes('feishu.cn') || url.includes('larksuite.com');
      const isNotion  = !isFeishu && url.includes('notion');

      // 记录页面类型，控制输出目标可见性
      currentPageType = isNotion ? 'notion' : isFeishu ? 'feishu' : null;

      if (isNotion) {
        // Notion 页面：显示"微信/飞书"双目标切换
        targetRow.classList.remove('hidden');
        targetFeishuBtn.classList.remove('hidden');
        // 保持上次选择的目标，根据目标决定是否显示模板行
        templateRow.classList.toggle('hidden', outputTarget === 'feishu');
      } else if (isFeishu) {
        // 飞书页面：只能转微信，隐藏飞书目标按钮
        targetRow.classList.remove('hidden');
        targetFeishuBtn.classList.add('hidden');
        setOutputTarget('wechat');
        templateRow.classList.remove('hidden');
      }

      if (!isNotion && !isFeishu) {
        setBadge('unsupported', '不支持');
        convertBtn.disabled = true;
        targetRow.classList.add('hidden');
        templateRow.classList.add('hidden');
        showStatus('error', '请在 Notion 或飞书文章页面使用本插件');
        return;
      }

      let resp = await pingTab(tab.id);

      if (!resp) {
        showStatus('loading', '正在连接页面...');
        try {
          await chrome.scripting.executeScript({
            target: { tabId: tab.id },
            files: ['content/notion-parser.js', 'content/feishu-parser.js', 'content/content.js'],
          });
          await sleep(200);
          resp = await pingTab(tab.id);
        } catch (_) {}
      }

      if (!resp) {
        setBadge('unknown', '连接失败');
        convertBtn.disabled = true;
        showStatus('error', '无法连接页面，请手动刷新后重试');
        return;
      }

      statusBar.className = 'status-bar status-bar--hidden';
      setBadge(
        resp.pageType === 'notion' ? 'notion' : 'feishu',
        resp.pageType === 'notion' ? 'Notion' : '飞书'
      );
    } catch (err) {
      setBadge('unknown', '错误');
      showStatus('error', '初始化失败：' + err.message);
    }
  }

  // ── 转换逻辑 ──────────────────────────────────────────────────

  convertBtn.addEventListener('click', async () => {
    if (!currentTab) return;
    lastParsedData = null;            // 本轮解析失败时，不允许切模板复用旧文
    remoteSeq++;                      // 丢掉上一轮还没回来的服务器排版
    templateSelect.disabled = true;   // 转换中不换模板
    convertBtn.disabled = true;
    copyBtn.disabled = true;
    segmentRow.classList.add('hidden');
    imageNote.classList.add('hidden');
    hideReco();
    showStatus('loading', '正在解析文档...');
    setPreviewLoading();

    try {
      // 1. 解析文档
      const resp = await sendMessage(currentTab.id, { action: 'parse' }, currentPageType === 'feishu' ? 90000 : 60000);
      if (!resp.success) throw new Error(resp.error || '解析失败');

      // 2. 图片转 Base64（默认开启）
      showStatus('loading', '正在转换图片...');
      await convertImages(currentTab.id, resp.data.blocks);
      if (resp.data.type === 'feishu') {
        const missing = flatBlocks(resp.data.blocks).filter(b => b.type === 'image')
          .flatMap((b, i) => /^data:image\//i.test(b.base64 || b.url) ? [] : [i + 1]);
        if (missing.length) throw new Error('飞书第 ' + missing.join('、') + ' 张图片未读到，请重新转换。');
      }

      // 选了服务器模板（如周哈里）：交给 zeooo.cc 排版，不加推荐阅读和文末板块。
      // 失败直接抛到下面的 catch：报错、清空预览、复制保持禁用，不退回十字路口。
      if (outputTarget !== 'feishu' && await resolveActiveTemplate() !== '') {
        lastParsedData = resp.data;
        await renderRemote(resp.data);
        convertBtn.disabled = false;
        return;
      }

      // 3. 格式化 & 渲染（根据输出目标选择 formatter）
      lastParsedData = resp.data;
      const isFeishuTarget = outputTarget === 'feishu';
      formattedHtml = isFeishuTarget
        ? formatToFeishu(resp.data)
        : formatToWechat(resp.data);
      renderPreview(formattedHtml, resp.data);
      convertBtn.disabled = false;
      // 复制先锁住，等推荐阅读那步定了再解锁（见 updateCopyGate）
      copyBtn.disabled = true;

      // 4. 分段切割（自动按块数决定段数）
      const nSeg = segCount(resp.data);
      formattedSegments = isFeishuTarget
        ? splitFormatToFeishu(resp.data, nSeg)
        : splitFormatToWechat(resp.data, nSeg);
      renderSegmentButtons(formattedSegments);

      // 5. 推荐阅读：拉候选。没配密钥、拉失败、无候选都会直接放行，
      //    不挡着人复制。
      await loadRecommendations(resp.data);
      updateCopyGate();

      // 6. 图片提示
      const blocks = resp.data.blocks;
      const hasImages = flatBlocks(blocks).some(b => b.type === 'image');
      const hasBase64 = flatBlocks(blocks).some(b => b.type === 'image' && b.base64);
      if (hasImages) {
        imageNote.classList.remove('hidden');
        imageNoteTxt.textContent = hasBase64
          ? isFeishuTarget
            ? '图片已转 Base64，粘贴到飞书后自动上传'
            : '图片已转 Base64，粘贴后可离线显示'
          : isFeishuTarget
            ? '图片 URL 已包含，粘贴到飞书时会自动加载'
            : '图片 URL 已包含，需在微信编辑器中手动上传';
      }

      const targetName = isFeishuTarget ? '飞书文档' : '微信编辑器';
      showStatus('success', recoResolved
        ? `转换成功 — 可完整复制或分段复制到${targetName}`
        : '转换成功 — 请先选择推荐阅读，再复制');
    } catch (err) {
      convertBtn.disabled = false;
      showStatus('error', err.message);
      resetPreview();
    } finally {
      templateSelect.disabled = false;
    }
  });

  // ── 推荐阅读 ─────────────────────────────────────────────────
  //
  // 候选和卡片都由 zeooo.cc 出：插件里没有 chromium、没有内嵌字体，
  // 封面在 mmbiz 上还有防盗链（canvas.toDataURL 会因画布污染直接抛异常）。
  // 插件只负责让人勾选，然后把服务端返回的 HTML 拼到正文末尾。

  const RECO_API = 'https://zeooo.cc';

  // 密钥内置，装上即用，不需要配置。
  // 这是一枚只读凭证：只能调 /api/recommend、/api/recommend-html、
  // /api/accounts，以及模板列表 /api/templates、服务器排版 /api/format（只排版不落库），
  // 发布、建草稿、账号管理全都调不到。
  // 拿到插件包的人能看到文章库，但改不了任何东西。
  // ⚙ 里可以覆盖它 —— 换 key 时不必重新打包。
  const DEFAULT_RECO_KEY = '636204a12941cb6390403f04c7c4c32ff88c1bdf2f284b1a4ca518c4dab32f79';

  async function getRecoKey() {
    const saved = await new Promise(r =>
      chrome.storage.local.get('recoKey', d => r(d.recoKey))
    );
    // 空字符串表示用户主动清除过，此时不回落到内置 key
    return saved === undefined ? DEFAULT_RECO_KEY : saved;
  }
  const recoPanel   = document.getElementById('recoPanel');
  const recoHint    = document.getElementById('recoHint');
  const recoList    = document.getElementById('recoList');
  const recoFoot    = document.getElementById('recoFoot');
  const recoToggle  = document.getElementById('recoToggleAll');
  const recoSkip    = document.getElementById('recoSkipBtn');
  const recoConfirm = document.getElementById('recoConfirmBtn');

  let recoCandidates = [];
  let recoAccount    = '';
  let recoResolved   = false;   // 本轮推荐是否已定（选完 / 跳过 / 无候选）

  async function recoFetch(path, body) {
    const key = await getRecoKey();
    if (!key) throw new Error('推荐服务密钥已被清除，可在 ⚙ 里重新填入');
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 90000);
    try {
      const res = await fetch(`${RECO_API}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Extension-Key': key },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
      const data = await res.json().catch(() => ({}));
      if (!data.ok) throw new Error(data.error || `HTTP ${res.status}`);
      return data;
    } finally { clearTimeout(timer); }
  }

  // 文末固定板块（「加入会员群」）。跳过推荐、拉取失败、没配密钥、
  // 无候选这几条路径都不会调 recommend-html，所以单独取一次，
  // 保证任何情况下文末都有它。
  async function fetchTailBlock() {
    const key = await getRecoKey();
    if (!key) return '';
    try {
      const res = await fetch(`${RECO_API}/api/tail-block`, { headers: { 'X-Extension-Key': key } });
      const d = await res.json();
      return d.ok ? (d.html || '') : '';
    } catch (e) {
      console.warn('[Reco] 取文末板块失败:', e.message);
      return '';
    }
  }

  // 推荐已定、准备解锁复制时调用：把文末板块补上（只补一次）
  let tailAppended = false;
  async function appendTailBlock() {
    if (tailAppended || !formattedHtml) return;
    const html = await fetchTailBlock();
    if (!html) return;
    tailAppended = true;
    appendRecommendBlock(html);
  }

  // 从解析结果里抽正文纯文本，喂给推荐算法
  function plainTextOf(parsed) {
    const TEXT = new Set(['h1','h2','h3','h4','h5','h6','paragraph','quote',
                          'callout','bulleted_list_item','numbered_list_item','toggle']);
    const out = [];
    (function walk(blocks) {
      for (const b of blocks || []) {
        if (!b) continue;
        if (TEXT.has(b.type) && b.content) out.push(String(b.content).trim());
        if (b.children) walk(b.children);
        if (b.items)    walk(b.items);
      }
    })(parsed.blocks);
    return out.join('\n').slice(0, 4000);
  }

  function hideReco() {
    recoPanel.classList.add('hidden');
    recoList.innerHTML = '';
    recoFoot.classList.add('hidden');
    recoToggle.classList.add('hidden');
  }

  // 拉候选。失败或无候选都直接放行，不挡着人复制。
  async function loadRecommendations(parsed) {
    recoResolved  = false;
    recoCandidates = [];
    tailAppended  = false;
    if (outputTarget === 'feishu') { recoResolved = true; return; }  // 飞书不加推荐与会员群

    const key = await getRecoKey();
    if (!key) { recoResolved = true; return; }   // 密钥被清除过就当这功能整个关了

    recoPanel.classList.remove('hidden');
    recoHint.textContent = '正在查找相关文章…';
    recoList.innerHTML = '';

    try {
      if (!recoAccount) {
        const res = await fetch(`${RECO_API}/api/accounts`, { headers: { 'X-Extension-Key': key } });
        const d = await res.json();
        recoAccount = (d.accounts && d.accounts[0] && d.accounts[0].name) || '';
      }
      if (!recoAccount) throw new Error('服务端没有配置公众号');

      const { candidates } = await recoFetch('/api/recommend', {
        accountName: recoAccount,
        title: parsed.title || '',
        bodyText: plainTextOf(parsed),
      });
      recoCandidates = candidates || [];

      if (recoCandidates.length === 0) {
        recoResolved = true;
        hideReco();
        await appendTailBlock();   // 没有推荐，但会员群还是要有
        return;
      }
      renderRecoList();
    } catch (e) {
      // 推荐挂了不该挡住排版这件正事
      console.warn('[Reco] 拉取失败:', e.message);
      recoResolved = true;
      hideReco();
      await appendTailBlock();   // 推荐挂了，会员群还是要有
    }
  }

  function renderRecoList() {
    recoHint.textContent = `找到 ${recoCandidates.length} 篇相关文章，勾选后合成到文末`;
    recoToggle.classList.remove('hidden');
    recoToggle.textContent = '全选';
    recoFoot.classList.remove('hidden');
    recoList.innerHTML = recoCandidates.map(c => `
      <label class="reco-item">
        <input type="checkbox" class="reco-check" value="${c.id}">
        <img src="${esc(c.thumbUrl || '')}" alt="" referrerpolicy="no-referrer" loading="lazy">
        <div style="flex:1;min-width:0">
          <div class="reco-title">${esc(c.title)}</div>
          <div class="reco-meta">${esc((c.publishedAt || '').slice(0, 10))} · ${esc((c.sharedEntities || []).slice(0, 3).join('、'))}</div>
        </div>
      </label>`).join('');
  }

  recoToggle.addEventListener('click', () => {
    const boxes = [...recoList.querySelectorAll('.reco-check')];
    const target = !boxes.every(b => b.checked);
    boxes.forEach(b => { b.checked = target; });
    recoToggle.textContent = target ? '全不选' : '全选';
  });

  recoSkip.addEventListener('click', async () => {
    recoResolved = true;
    hideReco();
    await appendTailBlock();
    updateCopyGate();
    showStatus('success', '已跳过推荐阅读，可以复制了');
  });

  recoConfirm.addEventListener('click', async () => {
    const ids = [...recoList.querySelectorAll('.reco-check:checked')].map(b => Number(b.value));
    if (ids.length === 0) { recoSkip.click(); return; }

    recoConfirm.disabled = true;
    recoSkip.disabled = true;
    recoHint.textContent = `正在合成 ${ids.length} 张卡片…`;
    try {
      const { html, count, skipped } = await recoFetch('/api/recommend-html', {
        accountName: recoAccount, selectedIds: ids,
      });
      if (html) { appendRecommendBlock(html); tailAppended = true; }  // 该接口已带上文末板块
      recoResolved = true;
      hideReco();
      updateCopyGate();
      showStatus('success', skipped
        ? `已加入 ${count} 篇推荐（${skipped} 篇封面取不到被跳过）`
        : `已加入 ${count} 篇推荐阅读，可以复制了`);
    } catch (e) {
      recoHint.textContent = '合成失败：' + e.message;
      showStatus('error', '推荐卡片合成失败：' + e.message);
    } finally {
      recoConfirm.disabled = false;
      recoSkip.disabled = false;
    }
  });

  // 把推荐块拼进正文。整篇和分段都要处理 —— 分段时只进最后一段。
  function appendRecommendBlock(html) {
    formattedHtml = insertBeforeLastSection(formattedHtml, html);
    if (formattedSegments && formattedSegments.length) {
      const last = formattedSegments.length - 1;
      formattedSegments[last] = insertBeforeLastSection(formattedSegments[last], html);
    }
    renderPreview(formattedHtml, lastParsedData);
  }

  // 排版结果最外层是一个 <section>，推荐块必须落在它里面，
  // 否则丢掉基础字体和字色。
  function insertBeforeLastSection(wrapped, html) {
    const at = String(wrapped || '').lastIndexOf('</section>');
    return at < 0 ? (wrapped || '') + html
                  : wrapped.slice(0, at) + html + wrapped.slice(at);
  }

  // 复制门禁：推荐没定完之前不让复制，避免复制到一半的版本
  function updateCopyGate() {
    const ready = !!formattedHtml && recoResolved;
    copyBtn.disabled = !ready;
    [...segmentBtns.querySelectorAll('button')].forEach(b => { b.disabled = !ready; });
  }

  // ── 服务器模板（周哈里等）──────────────────────────────────────

  // 带只读凭证拉模板列表，5 秒超时；去掉 crossing（十字路口固定在本地）。失败返回 []。
  async function fetchTemplates() {
    try {
      const key = await getRecoKey();
      if (!key) return [];
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 5000);
      try {
        const res = await fetch(`${RECO_API}/api/templates`, {
          headers: { 'X-Extension-Key': key }, signal: ctrl.signal,
        });
        const d = await res.json();
        if (!d.ok || !Array.isArray(d.templates)) return [];
        return d.templates
          .filter(t => t && t.id && t.id !== 'crossing')
          .map(t => ({ id: String(t.id), name: String(t.name || t.id) }));
      } finally { clearTimeout(timer); }
    } catch (e) {
      console.warn('[模板] 拉取列表失败:', e.message);
      return [];
    }
  }

  // 上传前把图片 base64 换成占位符 zhimg://<序号>（几 MB 的图没必要来回传），排完再换回来。
  // 遍历顺序和 collectImageUrls 一致。
  function stripImagesForUpload(parsed) {
    const payload = JSON.parse(JSON.stringify(parsed));
    const saved = [];
    (function walk(blocks) {
      for (const b of blocks || []) {
        if (!b) continue;
        if (b.type === 'image' && b.base64) {
          b.url = `zhimg://${saved.length}`;
          saved.push(b.base64);
          delete b.base64;
        }
        walk(b.children);
        if (b.columns) b.columns.forEach(walk);
        if (b.items) b.items.forEach(item => walk(item.children));
      }
    })(payload.blocks);
    const restore = html => String(html || '')
      .replace(/zhimg:\/\/(\d+)/g, (m, i) => (saved[i] !== undefined ? saved[i] : m));
    return { payload, restore };
  }

  // 请 zeooo.cc 用指定模板排版，60 秒超时。连不上、超时、服务器报错一律抛「XX模板需要连接 zeooo.cc」。
  async function formatRemote(parsed, templateId, n) {
    const name = templateName(templateId);
    const { payload, restore } = stripImagesForUpload(parsed);
    let data;
    try {
      const key = await getRecoKey();
      if (!key) throw new Error('密钥已在 ⚙ 里清除');
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 60000);
      try {
        const res = await fetch(`${RECO_API}/api/format`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Extension-Key': key },
          body: JSON.stringify({ parsed: payload, template: templateId, segments: n }),
          signal: ctrl.signal,
        });
        data = await res.json().catch(() => ({}));
        if (!data.ok) throw new Error(data.error || `HTTP ${res.status}`);
        if (typeof data.html !== 'string' || !data.html) throw new Error('服务器没返回排版结果');
      } finally { clearTimeout(timer); }
    } catch (e) {
      const why = e.name === 'AbortError' ? '超时' : e.name === 'TypeError' ? '连不上' : e.message;
      throw new Error(`${name}模板需要连接 zeooo.cc（${why}）`);
    }
    return {
      html: restore(data.html),
      segments: (Array.isArray(data.segments) ? data.segments : []).map(restore),
    };
  }

  // 服务器排版并展示。只认最新一次请求；过期的结果和报错都丢掉。失败抛错，由调用方处理。
  async function renderRemote(parsed) {
    const seq = ++remoteSeq;
    const id = activeTemplateId;
    let out;
    try {
      out = await formatRemote(parsed, id, segCount(parsed));
    } catch (err) {
      if (seq !== remoteSeq) return;
      throw err;
    }
    if (seq !== remoteSeq) return;
    formattedHtml = out.html;
    formattedSegments = out.segments;
    renderPreview(formattedHtml, parsed);
    renderSegmentButtons(formattedSegments);
    // 服务器模板不加推荐阅读和文末板块
    recoResolved = true;
    tailAppended = true;
    hideReco();
    updateCopyGate();
    showStatus('success', `「${templateName(id)}」排版完成 — 可完整复制或分段复制到微信编辑器`);
  }

  // ── 推荐服务配置 ─────────────────────────────────────────────
  const recoSetup     = document.getElementById('recoSetup');
  const recoKeyInput  = document.getElementById('recoKeyInput');
  const recoSetupMsg  = document.getElementById('recoSetupMsg');

  document.getElementById('recoSetupBtn').addEventListener('click', async () => {
    const key = await getRecoKey();
    recoKeyInput.value = key;
    recoSetupMsg.textContent = key
      ? (key === DEFAULT_RECO_KEY ? '使用内置密钥，无需配置' : '使用自定义密钥')
      : '密钥已清除，推荐阅读功能关闭';
    recoSetup.classList.toggle('hidden');
  });

  document.getElementById('recoKeySave').addEventListener('click', async () => {
    const key = recoKeyInput.value.trim();
    if (!key) { recoSetupMsg.textContent = '请填入密钥'; return; }
    recoSetupMsg.textContent = '正在验证…';
    try {
      const res = await fetch(`${RECO_API}/api/accounts`, { headers: { 'X-Extension-Key': key } });
      const d = await res.json();
      if (!d.ok) throw new Error(d.error || `HTTP ${res.status}`);
      chrome.storage.local.set({ recoKey: key });
      recoAccount = (d.accounts && d.accounts[0] && d.accounts[0].name) || '';
      recoSetupMsg.textContent = recoAccount
        ? `已保存，公众号：${recoAccount}`
        : '已保存，但服务端没有配置公众号';
    } catch (e) {
      recoSetupMsg.textContent = '验证失败：' + e.message;
    }
  });

  document.getElementById('recoKeyClear').addEventListener('click', () => {
    chrome.storage.local.set({ recoKey: '' });   // 空串 = 主动关闭，不回落到内置 key
    recoKeyInput.value = '';
    recoAccount = '';
    recoSetupMsg.textContent = '已关闭推荐阅读。要恢复请重新填入密钥';
  });

  document.getElementById('recoKeyClose').addEventListener('click', () => {
    recoSetup.classList.add('hidden');
  });

  // ── 分段按钮渲染 ──────────────────────────────────────────────

  function renderSegmentButtons(segments) {
    segmentBtns.innerHTML = '';
    if (segments.length < 2) { segmentRow.classList.add('hidden'); return; }
    // 按钮建好后由 updateCopyGate 统一决定禁用与否

    segments.forEach((seg, i) => {
      const btn = document.createElement('button');
      btn.className = 'btn--seg';
      const chars = stripTags(seg).length;
      const label = `第${i + 1}段 (${chars.toLocaleString()}字)`;
      btn.textContent = label;
      btn.addEventListener('click', async () => {
        try {
          await copyHtmlToClipboard(seg);
          btn.classList.add('btn--seg--ok');
          btn.textContent = `✅ 第${i + 1}段已复制`;
          setTimeout(() => {
            btn.classList.remove('btn--seg--ok');
            btn.textContent = label;
          }, 2500);
        } catch (err) {
          showStatus('error', '复制失败：' + err.message);
        }
      });
      segmentBtns.appendChild(btn);
    });

    segmentRow.classList.remove('hidden');
  }

  // ── 图片转 Base64：双重策略 ───────────────────────────────────

  async function convertImages(tabId, blocks) {
    // 逐张传递，当文档图片合计超过 Chrome 消息大小上限时仍能完整读取。
    const images = flatBlocks(blocks).filter(b => b.type === 'image');
    for (const [i, block] of images.entries()) {
      if (!block._feishuImage) continue;
      const r = await sendMessage(tabId, {action:'readFeishuImage', id:block._feishuImage}).catch(() => null);
      if (!r?.success || !/^data:image\//i.test(r.data)) {
        throw new Error(`飞书第 ${i + 1} 张图片未读到，请重新转换。`);
      }
      block.base64 = r.data;
      delete block._feishuImage;
    }
    const urlSet = new Set();
    collectImageUrls(blocks, urlSet);
    const urls = [...urlSet];
    if (urls.length === 0) return;

    let base64Map = {};

    // 非 blob URL → background script 逐张转换（避免超过 Chrome 64MB 消息限制）
    const regularUrls = urls.filter(u => !u.startsWith('blob:'));
    if (regularUrls.length > 0) {
      const results = await Promise.all(regularUrls.map(url =>
        new Promise(resolve => {
          const timer = setTimeout(() => resolve(null), 15000);
          chrome.runtime.sendMessage({ action: 'fetchImageAsBase64', url }, r => {
            clearTimeout(timer);
            resolve(r);
          });
        }).catch(() => null)
      ));
      results.forEach(r => { if (r && r.success && r.data) base64Map[r.url] = r.data; });
    }

    // blob URL + background 未成功的 URL → MAIN world（有页面 auth cookie）
    const remaining = urls.filter(u => !base64Map[u]);
    if (remaining.length > 0) {
      try {
        const results = await chrome.scripting.executeScript({
          target: { tabId },
          world: 'MAIN',
          func: async (imageUrls) => {
            const toBase64 = (url) => fetch(url, { credentials: 'same-origin' })
              .then(r => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.blob(); })
              .then(blob => new Promise((res, rej) => {
                const reader = new FileReader();
                reader.onloadend = () => res(reader.result);
                reader.onerror = rej;
                reader.readAsDataURL(blob);
              }))
              .catch(() => null);
            const results = await Promise.all(imageUrls.map(toBase64));
            const map = {};
            imageUrls.forEach((url, i) => { if (results[i]) map[url] = results[i]; });
            return map;
          },
          args: [remaining],
        });
        Object.assign(base64Map, (results[0] && results[0].result) || {});
      } catch (_) {}
    }

    applyBase64(blocks, base64Map);
  }

  function collectImageUrls(blocks, urlSet) {
    for (const block of blocks || []) {
      if (!block) continue;
      if (block.type === 'image' && block.url) urlSet.add(block.url);
      collectImageUrls(block.children, urlSet);
      if (block.columns) block.columns.forEach(col => collectImageUrls(col, urlSet));
      if (block.items) block.items.forEach(item => collectImageUrls(item.children, urlSet));
    }
  }

  function applyBase64(blocks, map) {
    for (const block of blocks || []) {
      if (!block) continue;
      if (block.type === 'image' && block.url && map[block.url]) block.base64 = map[block.url];
      applyBase64(block.children, map);
      if (block.columns) block.columns.forEach(col => applyBase64(col, map));
      if (block.items) block.items.forEach(item => applyBase64(item.children, map));
    }
  }

  function flatBlocks(blocks, acc = []) {
    for (const b of blocks || []) {
      if (!b) continue;
      acc.push(b);
      flatBlocks(b.children, acc);
      if (b.columns) b.columns.forEach(col => flatBlocks(col, acc));
    }
    return acc;
  }

  // ── 完整复制 ──────────────────────────────────────────────────

  copyBtn.addEventListener('click', async () => {
    if (!formattedHtml) return;
    try {
      await copyHtmlToClipboard(formattedHtml);
      copyBtn.classList.add('btn--copied');
      copyBtn.querySelector('.btn-icon').textContent = '✅';
      copyBtn.querySelector('.btn-icon').nextSibling.textContent = ' 已复制！';
      setTimeout(() => {
        copyBtn.classList.remove('btn--copied');
        copyBtn.querySelector('.btn-icon').textContent = '📋';
        copyBtn.querySelector('.btn-icon').nextSibling.textContent = ' 完整复制';
      }, 2000);
    } catch (err) {
      showStatus('error', '复制失败：' + err.message);
    }
  });

  async function copyHtmlToClipboard(html) {
    if (navigator.clipboard && window.ClipboardItem) {
      await navigator.clipboard.write([
        new ClipboardItem({
          'text/html':  new Blob([html],            { type: 'text/html' }),
          'text/plain': new Blob([stripTags(html)], { type: 'text/plain' }),
        }),
      ]);
      return;
    }

    const el = document.createElement('div');
    el.contentEditable = 'true';
    el.style.cssText = 'position:fixed;top:0;left:0;width:677px;height:1px;overflow:hidden;opacity:0.01;pointer-events:none;z-index:-9999;';
    el.innerHTML = html;
    document.body.appendChild(el);
    el.focus();
    const range = document.createRange();
    range.selectNodeContents(el);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (_) {}
    sel.removeAllRanges();
    document.body.removeChild(el);
    if (ok) return;

    throw new Error('浏览器不支持复制，请手动选中预览内容后 Ctrl+C');
  }

  // ── 工具函数 ──────────────────────────────────────────────────

  function sendMessage(tabId, msg, timeout = 15000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('解析超时，请刷新页面后重试')), timeout);
      chrome.tabs.sendMessage(tabId, msg, resp => {
        clearTimeout(timer);
        if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
        else resolve(resp);
      });
    });
  }

  function pingTab(tabId) {
    return new Promise(resolve => {
      chrome.tabs.sendMessage(tabId, { action: 'ping' }, resp => {
        resolve(chrome.runtime.lastError ? null : resp);
      });
    });
  }

  function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
  // 候选标题来自服务端，进 innerHTML 前必须转义
  function esc(t) {
    return String(t == null ? '' : t)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function stripTags(html) {
    const d = document.createElement('div');
    d.innerHTML = html;
    return d.textContent || d.innerText || '';
  }

  function setBadge(type, text) {
    badge.textContent = text;
    badge.className = `badge badge--${type}`;
  }

  function showStatus(type, text) {
    statusBar.className = `status-bar status-bar--${type}`;
    statusText.textContent = text;
    statusIcon.textContent = type === 'loading' ? '⏳' : type === 'success' ? '✅' : '❌';
  }

  function setPreviewLoading() {
    preview.innerHTML = `<div class="empty-state"><div class="empty-icon spinning">⚙️</div><div class="empty-text">正在解析并排版...</div></div>`;
  }

  function resetPreview() {
    preview.innerHTML = `<div class="empty-state"><div class="empty-icon">📄</div><div class="empty-text">转换失败，请重试</div></div>`;
    stats.textContent = '';
    formattedHtml = '';
    formattedSegments = [];
    segmentRow.classList.add('hidden');
  }

  function renderPreview(html, data) {
    preview.innerHTML = html;
    preview.querySelectorAll('img').forEach(img => {
      if (!img.src.startsWith('data:')) {
        img.addEventListener('error', () => {
          const ph = document.createElement('div');
          ph.className = 'img-placeholder';
          ph.textContent = '🖼 图片已包含在复制内容中';
          img.parentNode && img.parentNode.replaceChild(ph, img);
        });
      }
    });
    const charCount  = stripTags(html).length;
    const blockCount = (data.blocks || []).length;
    stats.textContent = `${blockCount} 个块 · ${charCount.toLocaleString()} 字`;
  }

  init();

  // 切换 Tab 时重新检测页面类型
  chrome.tabs.onActivated.addListener(() => init());
})();
