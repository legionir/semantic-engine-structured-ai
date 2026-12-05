const { chromium } = require('playwright');
const fs=require('fs');
const OUT=process.argv[2]||'./shots/mobile-portrait';
const theme=process.argv[3]||'light';
fs.mkdirSync(OUT,{recursive:true});
const T='token=testtoken123456789', B='http://127.0.0.1:7777';
const report=[];
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport:{width:390,height:844}, deviceScaleFactor:2, isMobile:true, hasTouch:true, colorScheme: theme });
  const p = await ctx.newPage();
  let errs=[]; p.on('console', m=>{ if(m.type()==='error') errs.push(m.text().slice(0,200))}); p.on('pageerror', e=>errs.push('PAGEERR '+e.message.slice(0,200)));
  const audit = async()=> p.evaluate(()=>{
    const W=innerWidth; const out={hOverflow: document.documentElement.scrollWidth>W+1, offRight:[], smallTargets:[], tinyText:0};
    for(const e of document.querySelectorAll('body *')){ const r=e.getBoundingClientRect(); const s=getComputedStyle(e);
      if(!r.width||!r.height||s.visibility==='hidden'||s.display==='none') continue;
      if(r.right>W+2 && r.left<W && out.offRight.length<8) out.offRight.push((e.id||e.className||e.tagName).toString().slice(0,40)+':'+Math.round(r.right));
      if(e.matches('button,a,[role=button],input[type=checkbox],select') && (r.height<40||r.width<40) && r.top<innerHeight && r.bottom>0 && out.smallTargets.length<15) out.smallTargets.push(((e.innerText||e.getAttribute('aria-label')||e.id||'').trim().slice(0,20))+` ${Math.round(r.width)}x${Math.round(r.height)}`);
      if(e.childNodes.length && [...e.childNodes].some(n=>n.nodeType===3&&n.textContent.trim()) && parseFloat(s.fontSize)<12 && r.top<innerHeight) out.tinyText++;
    } return out; });
  const shot = async(name)=>{ await p.waitForTimeout(900); await p.screenshot({path:`${OUT}/${name}.png`}); const a=await audit(); report.push({name, ...a, errors:errs}); errs=[];
    // scrolled variant
    const scrolled = await p.evaluate(()=>{ let best=null,bh=0; for(const e of document.querySelectorAll('*')){ const s=getComputedStyle(e); if(/(auto|scroll)/.test(s.overflowY) && e.scrollHeight>e.clientHeight+80 && e.clientHeight>200){ const r=e.getBoundingClientRect(); if(r.width>200 && r.bottom>0 && r.top<innerHeight && e.clientHeight>bh){best=e;bh=e.clientHeight}}} if(best){best.scrollTop=best.scrollHeight; return true} return false;});
    if(scrolled){ await p.waitForTimeout(400); await p.screenshot({path:`${OUT}/${name}--scrolled.png`}); }
  };
  // Home page
  await p.goto(`${B}/?${T}`); await shot('01-home-dashboard');
  await p.goto(`${B}/?tab=chat&${T}`); await shot('02-home-chat');
  await p.goto(`${B}/?tab=projects&${T}`); await shot('03-home-projects');
  // console
  const fresh = async()=>{ await p.goto(`${B}/console?${T}`); await p.waitForTimeout(1500); };
  await fresh(); await shot('10-console-chat');
  for (const [id,n] of [['tabTerminal','11-console-terminal'],['tabFiles','12-console-files'],['tabProjects','13-console-projects'],['tabMore','14-console-more-sheet']]) { await fresh(); await p.click('#'+id).catch(e=>report.push({name:n,clickErr:e.message.slice(0,120)})); await shot(n); }
  for (const [id,n] of [['composerOptionsToggle','15-composer-options'],['composerPaletteButton','16-command-palette'],['taskChangesButton','17-changes'],['reviewButton','18-review']]) { await fresh(); await p.click('#'+id).catch(e=>report.push({name:n,clickErr:e.message.slice(0,120)})); await shot(n); }
  const items=['sheetNewConversation','sheetNewProject','historyButton','discussionButton','templatesButton','processesButton','previewButton','schedulesButton','planButton','executionButton','eventsButton','logsButton','usageButton','systemButton','settingsButton','llmSettingsButton','mcpButton','skillsButton','agentsButton','notificationsButton'];
  let i=20; for(const id of items){ await fresh(); await p.click('#tabMore'); await p.waitForTimeout(500); await p.click('#'+id,{timeout:4000}).catch(e=>report.push({name:id,clickErr:e.message.slice(0,120)})); await shot(`${i++}-more-${id.replace(/Button$/,'').replace(/^sheet/,'')}`); }
  fs.writeFileSync(`${OUT}/_audit.json`, JSON.stringify(report,null,1));
  await b.close();
})();
