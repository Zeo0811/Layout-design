const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {JSDOM} = require('jsdom');
const {runPopup, crossingOpts} = require('./helpers/popup-harness');
const src = name => fs.readFileSync(path.join(__dirname, '../chrome-extension/content', name), 'utf8');

test('飞书离屏时撤销原 URL 仍可逐张取图，先传结构，取图后释放', async () => {
  const {window:w} = new JSDOM('<div data-block-type="page"><div data-block-id="a" data-block-type="image"><img src="blob:https://test.feishu.cn/example"><figcaption>示意图</figcaption></div><div data-block-id="b" data-block-type="image"><img src="https://internal-api-drive-stream.feishu.cn/example"></div></div>',{url:'https://test.feishu.cn/docx/demo',runScripts:'outside-only'});
  try {
    let listener,revoked=false;
    const calls=[];
    w.chrome={runtime:{onMessage:{addListener:cb=>{listener=cb;}}}};
    w.fetch=async (url,opts)=>{
      calls.push([url.split(':')[0],opts.credentials]);
      if(revoked)throw new Error('gone');
      return {ok:true,blob:async()=>new w.Blob([url.startsWith('blob:')?'a':'b'],{type:'image/png'})};
    };
    w.eval(src('feishu-parser.js')+'\n'+src('content.js'));
    const ask=msg=>new Promise(resolve=>listener(msg,{},resolve));
    const result=await ask({action:'parse'});
    assert.equal(result.success,true,result.error);
    revoked=true;
    assert.deepEqual(calls,[['blob','include'],['https','include']]);
    assert.ok(!JSON.stringify(result).includes('base64'));
    assert.equal(result.data.blocks[0].caption,'示意图');
    const ids=result.data.blocks.map(b=>b._feishuImage);
    for (const [i,id] of ids.entries()) {
      assert.ok(id);
      const r=await ask({action:'readFeishuImage',id});
      assert.equal(r.data,'data:image/png;base64,'+Buffer.from(i?'b':'a').toString('base64'));
      assert.equal((await ask({action:'readFeishuImage',id})).success,false);
    }
  } finally {w.close();}
});

test('图片没有从内容脚本取回时阻止复制并显示序号', async()=>{
  const base=crossingOpts('doc-feishu');
  const imgs=base.parsed.blocks.filter(b=>b.type==='image');
  imgs[1]._feishuImage='expired';
  const r=await runPopup(base);
  try {
    assert.equal(r.copyDisabled,true);
    assert.equal(r.copyHtml,undefined);
    assert.match(r.statusText,/第 2 张/);
  } finally {r.window.close();}
});

test('周哈里排版请求只传占位符，完整复制和分段复制均有原图', async()=>{
  const base=crossingOpts('doc-feishu');
  const data=['data:image/png;base64,YQ==','data:image/png;base64,Yg=='];
  base.parsed.blocks=[{type:'image',_feishuImage:'first'},{type:'image',_feishuImage:'last'}];
  const r=await runPopup({...base,storage:{activeTemplate:'zhouhali'},
    feishuImages:{first:data[0],last:data[1]},
    routes:{'/api/format':body=>{
      const segments=body.parsed.blocks.map(b=>'<img src="'+b.url+'">');
      return {json:{ok:true,html:segments.join(''),segments}};
    }}});
  try {
    const sent=r.fetchLog.find(f=>f.url.endsWith('/api/format')).body.parsed.blocks;
    assert.deepStrictEqual(sent,[{type:'image',url:'zhimg://0'},{type:'image',url:'zhimg://1'}]);
    assert.deepEqual(r.segmentHtml,data.map(d=>'<img src="'+d+'">'));
    assert.equal(r.copyHtml,r.segmentHtml.join(''));
  } finally {r.window.close();}
});

test('同一图片块先显示缩略图再加载清晰图，只保留一张清晰图', async()=>{
  const {window:w} = new JSDOM('<div data-block-type="page"><div data-block-id="a" data-block-type="image"><img src="blob:https://test.feishu.cn/small"></div></div>',{runScripts:'outside-only'});
  try {
    w.eval(src('feishu-parser.js'));
    const img=w.document.querySelector('img');
    Object.defineProperty(img,'naturalWidth',{get:()=>img.src.endsWith('small')?360:1226});
    Object.defineProperty(img,'naturalHeight',{get:()=>img.src.endsWith('small')?327:1115});
    const output=await w.scrollAndCollect(async b=>{
      if (b.url.endsWith('small')) img.src='blob:https://test.feishu.cn/large';
      return b;
    });
    assert.equal(output.blocks.length,1);
    assert.ok(output.blocks[0].url.endsWith('/large'));
  } finally { w.close(); }
});
