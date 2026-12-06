const { chromium } = require('playwright');
(async()=>{ const b=await chromium.launch(); const p=await b.newPage({viewport:{width:1900,height:1000},deviceScaleFactor:2});
for (const m of ['light','dark']) { await p.goto('file://'+__dirname+`/mock-${m}.html`); await p.waitForTimeout(500);
 for (const id of ['home','chat','projects','sheet']) await p.locator('#'+id).screenshot({path:`/workspace/work/mockups/${m}-${id}.png`}); }
await b.close(); })();
