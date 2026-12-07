const fs = require('fs'), path = require('path');
const I = n => fs.readFileSync(path.join(__dirname, '../node_modules/lucide-static/icons', n + '.svg'), 'utf8')
  .replace(/<!--.*?-->/gs, '').replace(/width="24" height="24"/, 'width="1em" height="1em"').replace('class="lucide', 'class="ic lucide');

const css = `
@font-face{font-family:PJS;font-weight:400;src:url(plus-jakarta-sans-latin-400-normal.woff2)}
@font-face{font-family:PJS;font-weight:500;src:url(plus-jakarta-sans-latin-500-normal.woff2)}
@font-face{font-family:PJS;font-weight:600;src:url(plus-jakarta-sans-latin-600-normal.woff2)}
@font-face{font-family:PJS;font-weight:700;src:url(plus-jakarta-sans-latin-700-normal.woff2)}
@font-face{font-family:PJS;font-weight:800;src:url(plus-jakarta-sans-latin-800-normal.woff2)}
@font-face{font-family:JBM;src:url(jetbrains-mono-latin-400-normal.woff2)}
:root{
 --bg:#F6F7FB; --surface:#FFFFFF; --surface-2:#F1F3F9; --line:rgba(15,23,42,.07); --line-2:rgba(15,23,42,.12);
 --text:#0B1020; --text-2:#475069; --text-3:#8A93A9;
 --accent:#5B5BF6; --accent-2:#8B5CF6; --accent-soft:rgba(91,91,246,.10); --grad:linear-gradient(135deg,#4F6BFF 0%,#7C5CFA 55%,#A855F7 100%);
 --ok:#12B76A; --ok-soft:rgba(18,183,106,.12); --warn:#F79009; --danger:#F04438;
 --r-sm:10px; --r-md:14px; --r-lg:20px; --r-xl:28px;
 --sh-1:0 1px 2px rgba(16,24,40,.04),0 1px 3px rgba(16,24,40,.06);
 --sh-2:0 8px 24px -6px rgba(16,24,40,.12),0 2px 6px rgba(16,24,40,.05);
 --sh-accent:0 10px 24px -8px rgba(91,91,246,.55);
}
.dark{
 --bg:#07090F; --surface:#10141F; --surface-2:#171C2A; --line:rgba(255,255,255,.06); --line-2:rgba(255,255,255,.11);
 --text:#EEF1F8; --text-2:#A3ACC2; --text-3:#6B7591; --accent:#8B8BFF; --accent-soft:rgba(139,139,255,.14);
 --sh-1:0 1px 0 rgba(255,255,255,.03) inset; --sh-2:0 12px 32px -8px rgba(0,0,0,.6);
}
*{box-sizing:border-box;margin:0;padding:0}
body{background:#E7E9F2;font-family:PJS,system-ui;-webkit-font-smoothing:antialiased;padding:40px;display:flex;flex-wrap:wrap;gap:40px}
.ic{display:inline-block;vertical-align:-.15em;stroke-width:1.9}
.phone{width:390px;height:844px;background:var(--bg);color:var(--text);position:relative;overflow:hidden;border-radius:0;font-size:15px;line-height:1.45;word-spacing:.06em}
.status{height:36px;display:flex;align-items:center;justify-content:space-between;padding:0 22px;font-size:13px;font-weight:600}
.status .dots{letter-spacing:2px;font-size:11px;color:var(--text-2)}
.appbar{display:flex;align-items:center;gap:10px;padding:6px 16px 4px}
.logo{width:34px;height:34px}
.logo img{width:34px;height:34px;display:block}
.dark .logo .l, .logo .d{display:none} .dark .logo .d{display:block}
.grow{flex:1}
.iconbtn{width:44px;height:44px;border-radius:14px;display:grid;place-items:center;color:var(--text-2);font-size:20px;background:transparent}
.iconbtn.soft{background:var(--surface);box-shadow:var(--sh-1);border:1px solid var(--line)}
.avatar{width:36px;height:36px;border-radius:50%;background:var(--grad);color:#fff;display:grid;place-items:center;font-weight:700;font-size:14px}
.hello{padding:8px 20px 2px}
.hello small{color:var(--text-3);font-weight:600;font-size:13px;letter-spacing:.01em}
.hello h1{font-size:28px;line-height:1.15;font-weight:800;letter-spacing:-.025em;margin-top:4px}
.hello h1 span{background:var(--grad);-webkit-background-clip:text;color:transparent}
.statusrow{display:flex;gap:6px;padding:12px 20px 0;overflow:hidden}.statusrow .pill{padding:0 10px;font-size:12.5px}
.pill{display:inline-flex;align-items:center;gap:6px;height:32px;padding:0 12px;border-radius:999px;background:var(--surface);border:1px solid var(--line);font-size:13px;font-weight:600;color:var(--text-2);white-space:nowrap;box-shadow:var(--sh-1)}
.dot{width:8px;height:8px;border-radius:50%;background:var(--ok);box-shadow:0 0 0 3px var(--ok-soft)}
.section{padding:18px 20px 0}
.sec-h{display:flex;align-items:baseline;justify-content:space-between;margin-bottom:10px}
.sec-h h2{font-size:17px;font-weight:700;letter-spacing:-.015em}
.sec-h a{font-size:13px;font-weight:600;color:var(--accent)}
.qa{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.qa .tile{height:76px;border-radius:var(--r-lg);background:var(--surface);border:1px solid var(--line);box-shadow:var(--sh-1);padding:14px;display:flex;flex-direction:column;justify-content:space-between}
.qa .tile .ico{width:34px;height:34px;border-radius:11px;display:grid;place-items:center;font-size:18px;background:var(--accent-soft);color:var(--accent)}
.qa .tile b{font-size:14.5px;font-weight:700}
.qa .tile.hero{background:var(--grad);color:#fff;border:0;box-shadow:var(--sh-accent)}
.qa .tile.hero .ico{background:rgba(255,255,255,.18);color:#fff}
.card{background:var(--surface);border:1px solid var(--line);border-radius:var(--r-lg);box-shadow:var(--sh-1)}
.cont{padding:14px;display:flex;gap:12px;align-items:center}
.cont .ic2{width:44px;height:44px;border-radius:14px;background:var(--surface-2);display:grid;place-items:center;font-size:20px;color:var(--text-2)}
.cont .t{font-weight:700;font-size:15px}
.cont .s{color:var(--text-3);font-size:13px;margin-top:1px}
.progress{height:4px;border-radius:4px;background:var(--surface-2);margin-top:8px;overflow:hidden}
.progress i{display:block;height:100%;width:62%;background:var(--grad);border-radius:4px}
.hscroll{display:flex;gap:10px;margin:0 -20px;padding:0 20px 4px;overflow:hidden}
.w{min-width:168px;padding:14px;height:132px;display:flex;flex-direction:column}
.w .h{display:flex;align-items:center;gap:6px;font-size:12.5px;font-weight:600;color:var(--text-3)}
.w .v{font-size:28px;font-weight:800;letter-spacing:-.03em;margin-top:auto}
.w .m{font-size:12.5px;color:var(--text-2);font-weight:500}
.neg{color:var(--danger);font-weight:700}
.spark{height:26px;margin-top:6px}
.tabbar{position:absolute;left:0;right:0;bottom:0;height:84px;padding:8px 18px 22px;background:color-mix(in srgb,var(--surface) 86%,transparent);backdrop-filter:blur(18px);border-top:1px solid var(--line);display:flex;justify-content:space-around}
.tab{width:84px;display:flex;flex-direction:column;align-items:center;gap:3px;font-size:11.5px;font-weight:600;color:var(--text-3)}
.tab .ti{width:56px;height:30px;border-radius:999px;display:grid;place-items:center;font-size:21px}
.tab.on{color:var(--text)} .tab.on .ti{background:var(--accent-soft);color:var(--accent)}
/* chat */
.chatbar{display:flex;align-items:center;gap:6px;padding:4px 10px 8px;border-bottom:1px solid var(--line)}
.ttl{display:flex;flex-direction:column;align-items:center;flex:1}
.ttl b{font-size:15.5px;font-weight:700;display:flex;align-items:center;gap:4px}
.ttl small{font-size:12px;color:var(--text-3);font-weight:500;display:flex;align-items:center;gap:5px}
.msgs{padding:16px 16px 0;display:flex;flex-direction:column;gap:14px}
.me{align-self:flex-end;max-width:82%;background:var(--grad);color:#fff;padding:11px 15px;border-radius:20px 20px 6px 20px;font-size:15px;box-shadow:var(--sh-accent)}
.ai{display:flex;gap:10px}
.ai .av{width:28px;height:28px;flex:0 0 28px;border-radius:9px;background:var(--surface);border:1px solid var(--line);display:grid;place-items:center}
.ai .av img{width:20px}
.ai .body{font-size:15px;color:var(--text);flex:1;min-width:0}
.ai .body p{margin-bottom:8px}
.code{background:#0D1120;color:#D7DCF0;border-radius:14px;font-family:JBM;font-size:12.5px;line-height:1.6;overflow:hidden;margin:6px 0 8px}
.code .ch{display:flex;justify-content:space-between;align-items:center;padding:7px 12px;background:#151A2C;color:#8A93B5;font-family:PJS;font-size:12px;font-weight:600}
.code pre{padding:10px 12px;white-space:pre}
.k{color:#C4A7FF}.s{color:#7EE0B5}.f{color:#7DB5FF}.c{color:#5E6889}
.acts{display:flex;gap:4px;color:var(--text-3);font-size:16px}
.acts span{width:32px;height:32px;display:grid;place-items:center;border-radius:10px}
.meta{font-size:12px;color:var(--text-3);font-weight:500;margin-left:auto;align-self:center}
.typing{display:inline-flex;gap:4px;padding:10px 12px;background:var(--surface);border:1px solid var(--line);border-radius:14px}
.typing i{width:6px;height:6px;border-radius:50%;background:var(--text-3);opacity:.5}.typing i:nth-child(2){opacity:.8}
.composer{position:absolute;left:12px;right:12px;bottom:96px;background:var(--surface);border:1px solid var(--line-2);border-radius:26px;box-shadow:var(--sh-2);padding:8px 8px 8px 8px}
.composer .in{padding:6px 8px 10px;font-size:15.5px;color:var(--text-3)}
.composer .row{display:flex;align-items:center;gap:6px}
.chip{display:inline-flex;align-items:center;gap:5px;height:34px;padding:0 12px;border-radius:999px;background:var(--surface-2);font-size:13px;font-weight:600;color:var(--text-2)}
.send{width:40px;height:40px;border-radius:50%;background:var(--grad);color:#fff;display:grid;place-items:center;font-size:19px;box-shadow:var(--sh-accent)}
.round{width:40px;height:40px;border-radius:50%;background:var(--surface-2);display:grid;place-items:center;color:var(--text-2);font-size:20px}
/* projects */
.title-l{padding:8px 20px 0;display:flex;align-items:center}
.title-l h1{font-size:30px;font-weight:800;letter-spacing:-.03em;flex:1}
.search{margin:12px 20px 0;height:46px;border-radius:14px;background:var(--surface);border:1px solid var(--line);display:flex;align-items:center;gap:10px;padding:0 14px;color:var(--text-3);font-size:15px;box-shadow:var(--sh-1)}
.seg{display:flex;gap:8px;padding:12px 20px 0}
.seg span{height:34px;padding:0 14px;border-radius:999px;display:inline-flex;align-items:center;font-size:13.5px;font-weight:600;color:var(--text-2);background:var(--surface);border:1px solid var(--line)}
.seg span.on{background:var(--text);color:var(--bg);border-color:transparent}
.plist{padding:14px 20px 0;display:flex;flex-direction:column;gap:10px}
.proj{padding:14px;display:flex;gap:12px}
.pa{width:44px;height:44px;border-radius:14px;display:grid;place-items:center;font-weight:800;font-size:17px;color:#fff;flex:0 0 44px}
.proj .t{font-weight:700;font-size:15.5px;display:flex;align-items:center;gap:8px}
.proj .s{font-size:13px;color:var(--text-3);margin-top:2px;display:flex;gap:10px;align-items:center}
.badge{font-size:11.5px;font-weight:700;padding:3px 8px;border-radius:999px}
.b-run{background:var(--accent-soft);color:var(--accent)}.b-ok{background:var(--ok-soft);color:var(--ok)}.b-wait{background:rgba(247,144,9,.12);color:var(--warn)}
.fab{position:absolute;right:20px;bottom:104px;height:56px;padding:0 22px 0 18px;border-radius:18px;background:var(--grad);color:#fff;display:flex;align-items:center;gap:8px;font-weight:700;font-size:15px;box-shadow:var(--sh-accent)}
/* sheet */
.scrim{position:absolute;inset:0;background:rgba(5,8,20,.42)}
.sheet{position:absolute;left:0;right:0;bottom:0;height:620px;background:var(--surface);border-radius:28px 28px 0 0;box-shadow:0 -12px 40px rgba(0,0,0,.18);padding:8px 0 0}
.handle{width:40px;height:5px;border-radius:5px;background:var(--line-2);margin:4px auto 10px}
.sheet .sh{display:flex;align-items:center;padding:0 20px 8px}
.sheet .sh h3{font-size:20px;font-weight:800;letter-spacing:-.02em;flex:1}
.grp{padding:12px 20px 4px;font-size:12.5px;font-weight:700;color:var(--text-3);letter-spacing:.02em}
.row2{display:flex;align-items:center;gap:12px;padding:10px 20px;min-height:60px}
.row2 .ri{width:40px;height:40px;border-radius:12px;background:var(--surface-2);display:grid;place-items:center;font-size:18px;color:var(--text-2)}
.row2 .t{font-weight:650;font-weight:600;font-size:15px}
.row2 .s{font-size:12.5px;color:var(--text-3)}
.row2.on{background:var(--accent-soft)} .row2.on .ri{background:var(--accent);color:#fff}
.swipe{display:flex;margin-left:auto;gap:0}
.label{font:700 14px PJS;color:#475069;width:100%;margin-bottom:-24px}
`;

const tabbar = on => `<nav class="tabbar">${[['house','Home'],['message-square','Chat'],['folder','Projects']].map(([i,l])=>`<div class="tab ${on===l?'on':''}"><div class="ti">${I(i)}</div>${l}</div>`).join('')}</nav>`;
const status = `<div class="status"><span>9:41</span><span class="dots">●●● ▮</span></div>`;
const logo = `<div class="logo"><img class="l" src="light-logo.webp"><img class="d" src="dark-logo.webp"></div>`;
const spark = (c,pts) => `<svg class="spark" viewBox="0 0 140 26" preserveAspectRatio="none"><polyline fill="none" stroke="${c}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" points="${pts}"/></svg>`;

const home = `<div class="phone" id="home">${status}
<div class="appbar">${logo}<div class="grow"></div><div class="iconbtn soft">${I('search')}</div><div class="iconbtn soft">${I('bell')}</div><div class="avatar">Y</div></div>
<div class="hello"><small>Sunday, Dec 6</small><h1>Good evening.<br><span>What should we build?</span></h1></div>
<div class="statusrow"><span class="pill"><span class="dot"></span>Server healthy</span><span class="pill">${I('cpu')} auto-switch</span><span class="pill">${I('activity')} 1 run</span></div>
<div class="section"><div class="qa">
<div class="tile hero"><div class="ico">${I('sparkles')}</div><b>New task</b></div>
<div class="tile"><div class="ico">${I('message-square-plus')}</div><b>Quick chat</b></div>
<div class="tile"><div class="ico">${I('folder-plus')}</div><b>New project</b></div>
<div class="tile"><div class="ico">${I('square-terminal')}</div><b>Terminal</b></div></div></div>
<div class="section"><div class="sec-h"><h2>Continue</h2><a>All runs</a></div>
<div class="card cont"><div class="ic2">${I('loader')}</div><div class="grow"><div class="t">Refactor auth middleware</div><div class="s">step 5 of 8 · 2 min ago</div><div class="progress"><i></i></div></div><div style="color:var(--text-3);font-size:20px">${I('chevron-right')}</div></div></div>
<div class="section"><div class="sec-h"><h2>Widgets</h2><a>Edit</a></div>
<div class="hscroll">
<div class="card w"><div class="h">${I('cloud-sun')} Weather · Newark</div><div class="v">17°</div><div class="m">Clear · feels 16° · 73%</div></div>
<div class="card w"><div class="h">${I('bitcoin')} Bitcoin</div><div class="v">$43,214</div><div class="m"><span class="neg">−10.57%</span> · 24h</div></div>
<div class="card w"><div class="h">${I('zap')} Tokens today</div><div class="v">48.2k</div><div class="m">12 requests</div></div>
</div></div>
${tabbar('Home')}</div>`;

const chat = `<div class="phone" id="chat">${status}
<div class="chatbar"><div class="iconbtn">${I('layout-grid')}</div><div class="ttl"><b>Fix flaky login test ${I('chevron-down')}</b><small><span class="dot" style="width:6px;height:6px;box-shadow:none"></span>website-redesign · auto-switch</small></div><div class="iconbtn">${I('ellipsis')}</div></div>
<div class="msgs">
<div class="me">The login test fails about 1 in 10 runs on CI. Can you find why?</div>
<div class="ai"><div class="av"><img src="light-logo.webp"></div><div class="body">
<p>It's a race: the test clicks <b>Sign in</b> before the session cookie is written, so the redirect sometimes lands on <code style="font-family:JBM;font-size:13px;background:var(--surface-2);padding:1px 5px;border-radius:6px">/login</code> again.</p>
<div class="code"><div class="ch"><span>test/auth.spec.js</span><span>${I('copy')} Copy</span></div><pre><span class="k">await</span> page.<span class="f">click</span>(<span class="s">'#signin'</span>);
<span class="k">await</span> page.<span class="f">waitForURL</span>(<span class="s">'**/console'</span>);</pre></div>
<div style="display:flex"><div class="acts"><span>${I('copy')}</span><span>${I('git-branch')}</span><span>${I('play')}</span></div><span class="meta">12.4k in · 380 out</span></div>
</div></div>
<div class="ai"><div class="av"><img src="light-logo.webp"></div><div class="typing"><i></i><i></i><i></i></div></div>
</div>
<div class="composer"><div class="in">Ask a follow-up…</div><div class="row"><div class="round">${I('plus')}</div><span class="chip">${I('cpu')} Auto</span><span class="chip">${I('check')} Prompt</span><div class="grow"></div><div class="send">${I('arrow-up')}</div></div></div>
${tabbar('Chat')}</div>`;

const projects = `<div class="phone" id="projects">${status}
<div class="title-l"><h1>Projects</h1><div class="iconbtn soft">${I('ellipsis')}</div></div>
<div class="search">${I('search')} Search projects</div>
<div class="seg"><span class="on">All 4</span><span>Running 1</span><span>Waiting 1</span><span>Recent</span></div>
<div class="plist">
<div class="card proj"><div class="pa" style="background:linear-gradient(135deg,#4F6BFF,#A855F7)">W</div><div class="grow"><div class="t">website-redesign <span class="badge b-run">Running</span></div><div class="s">${I('git-branch')} ui/mobile · 2 min ago</div><div class="progress"><i></i></div></div></div>
<div class="card proj"><div class="pa" style="background:linear-gradient(135deg,#F79009,#F04438)">D</div><div class="grow"><div class="t">data-pipeline <span class="badge b-wait">Needs approval</span></div><div class="s">${I('git-branch')} main · 1 h ago</div></div></div>
<div class="card proj"><div class="pa" style="background:linear-gradient(135deg,#12B76A,#0BA5EC)">S</div><div class="grow"><div class="t">semantic-engine <span class="badge b-ok">Idle</span></div><div class="s">${I('git-branch')} main · yesterday</div></div></div>
<div class="card proj"><div class="pa" style="background:linear-gradient(135deg,#475069,#0B1020)">C</div><div class="grow"><div class="t">structured-ai console</div><div class="s">${I('settings')} runs, files, terminal, settings</div></div></div>
</div>
<div class="fab">${I('plus')} New project</div>
${tabbar('Projects')}</div>`;

const sheet = `<div class="phone" id="sheet">${status}
<div class="chatbar"><div class="iconbtn">${I('layout-grid')}</div><div class="ttl"><b>Fix flaky login test ${I('chevron-down')}</b><small>website-redesign</small></div><div class="iconbtn">${I('ellipsis')}</div></div>
<div class="scrim"></div>
<div class="sheet"><div class="handle"></div><div class="sh"><h3>Conversations</h3><div class="iconbtn soft">${I('message-square-plus')}</div></div>
<div class="search" style="margin-top:0">${I('search')} Search chats</div>
<div class="grp">PINNED</div>
<div class="row2 on"><div class="ri">${I('pin')}</div><div class="grow"><div class="t">Fix flaky login test</div><div class="s">It's a race: the test clicks Sign in…</div></div><span class="s" style="font-size:12px;color:var(--text-3)">now</span></div>
<div class="grp">TODAY</div>
<div class="row2"><div class="ri">${I('message-square')}</div><div class="grow"><div class="t">Mobile header redesign</div><div class="s">Compact app bar with project switcher</div></div><span style="font-size:12px;color:var(--text-3)">18:20</span></div>
<div class="row2"><div class="ri">${I('file-code')}</div><div class="grow"><div class="t">Explain WidgetStore seeding</div><div class="s">Samples are copied only when…</div></div><span style="font-size:12px;color:var(--text-3)">14:02</span></div>
<div class="grp">YESTERDAY</div>
<div class="row2"><div class="ri">${I('terminal')}</div><div class="grow"><div class="t">Docker build fails on arm64</div><div class="s">node-pty needs python3 and make…</div></div><span style="font-size:12px;color:var(--text-3)">Sat</span></div>
<div class="row2"><div class="ri">${I('message-square')}</div><div class="grow"><div class="t">Usage export to CSV</div><div class="s">Added a by-day breakdown</div></div><span style="font-size:12px;color:var(--text-3)">Sat</span></div>
</div></div>`;

for (const mode of ['light', 'dark']) {
  const cls = mode === 'dark' ? 'dark' : '';
  const html = `<!doctype html><html><head><meta charset=utf-8><style>${css}</style></head><body class="${cls}">${[home, chat, projects, sheet].join('')}</body></html>`;
  fs.writeFileSync(path.join(__dirname, `mock-${mode}.html`), html);
}
