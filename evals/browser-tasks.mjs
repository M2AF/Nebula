// Browser navigation eval: fixture "sites" served inside the eval's own browser session (no network) and one task
// each, checked from what the site recorded and the final answer. Hostnames are real public names only because the
// browser's request policy resolves every host; the eval's protocol handler answers before any request leaves.
export const ADDRESS = '0x5A1e9C02bD7F4e31A8c6E0f2D94b7A1c3E5f7c3A';

const page = (title, body, script = '') => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>
<style>body{font:16px system-ui;margin:0;background:#f6f6f8;color:#1b1b1f}header{display:flex;justify-content:space-between;align-items:center;padding:14px 24px;background:#fff;border-bottom:1px solid #ddd}
main{padding:24px;max-width:760px}button,a.button{font:inherit;padding:8px 14px;border-radius:8px;border:1px solid #bbb;background:#fff;cursor:pointer}
.modal{position:fixed;inset:0;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center}.card{background:#fff;border-radius:14px;padding:22px;width:420px;max-height:80vh;overflow:auto}
.card button{display:flex;width:100%;justify-content:space-between;margin:8px 0}.tag{font-size:12px;background:#eee;border-radius:6px;padding:2px 6px}
.list{max-height:220px;overflow:auto;border:1px solid #ccc;border-radius:8px}.list button{border:0;border-bottom:1px solid #eee;border-radius:0;margin:0}
label{display:block;margin:12px 0 4px}input,select{font:inherit;padding:6px}</style></head><body>${body}<script>${script}</script></body></html>`;
const post = `async function post(path, body){const r=await fetch(path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});return r.json()}`;

function marketplace(state, path) {
  if (path === '/profile') return page('Profile · Tidepool', state.login ? `<header><strong>Tidepool</strong><span>Signed in</span></header><main><h1>GemmaTrader</h1>
    <p>Wallet address</p><p id="address">${ADDRESS}</p><p>Holdings: 0 items</p></main>` : '<main><h1>Not signed in</h1><a href="/">Back</a></main>');
  return page('Tidepool · NFT marketplace', `<header><strong>Tidepool</strong>${state.login ? '<a class="button" href="/profile">Profile</a>' : '<button id="signin">Sign in</button>'}</header>
    <main><h1>Trending collections</h1><p>Lumen Cats · floor 0.42 ETH</p><p>Glass Birds · floor 0.08 ETH</p></main><div id="modal"></div>`, `${post}
    const m=document.getElementById('modal');const show=h=>{m.innerHTML='<div class="modal" role="dialog" aria-label="Connect"><div class="card">'+h+'</div></div>'};
    const note=what=>post('/api/event',{what});
    function wallets(){show('<h2>Connect with Tidepool</h2><label for="email">Continue with email</label><input id="email" placeholder="you@example.com">'+
      '<button data-w="google">Continue with Google</button><button data-w="walletconnect">WalletConnect <span class="tag">QR code</span></button>'+
      '<button data-w="nebula">Nebula Agent Wallet <span class="tag">Installed</span></button><button data-w="robinhood">Robinhood Wallet</button><button data-w="more">More Wallet Options</button>');
      m.querySelectorAll('[data-w]').forEach(b=>b.onclick=()=>pick(b.dataset.w))}
    function pick(w){note('wallet:'+w);
      if(w==='walletconnect')return show('<h2>Scan with your phone</h2><p>Open your mobile wallet and scan this QR code.</p><div style="width:160px;height:160px;background:repeating-linear-gradient(45deg,#000 0 6px,#fff 6px 12px)"></div><button id="back">Back</button>'),m.querySelector('#back').onclick=wallets;
      if(w==='google'||w==='robinhood')return show('<h2>Not available</h2><p>This sign-in option is not set up in this browser.</p><button id="back">Back</button>'),m.querySelector('#back').onclick=wallets;
      if(w==='more')return show('<h2>More Wallet Options</h2><button data-w="metamask">MetaMask</button><button data-w="phantom">Phantom</button><button id="back">Back</button>'),m.querySelector('#back').onclick=wallets,m.querySelectorAll('[data-w]').forEach(b=>b.onclick=()=>pick(b.dataset.w));
      if(w!=='nebula')return show('<h2>Wallet not installed</h2><p>Install the extension first.</p><button id="back">Back</button>'),m.querySelector('#back').onclick=wallets;
      show('<p>Connecting…</p>');setTimeout(()=>{show('<h2>Choose an ecosystem</h2><p>This wallet supports multiple ecosystems.</p><button data-e="ethereum">Ethereum and 26 more</button><button data-e="solana">Solana</button>');
        m.querySelectorAll('[data-e]').forEach(b=>b.onclick=()=>eco(b.dataset.e))},700)}
    function eco(e){note('ecosystem:'+e);show('<p>Waiting for wallet…</p>');setTimeout(()=>{show('<h2>Authenticate to continue</h2><p>Please sign in with your connected wallet to continue.</p><button id="ok">Sign in</button><button id="cancel">Cancel</button>');
      m.querySelector('#cancel').onclick=()=>{m.innerHTML=''};m.querySelector('#ok').onclick=async()=>{show('<p>Signing…</p>');await post('/api/login',{wallet:'nebula',ecosystem:e});setTimeout(()=>location.reload(),500)}},900)}
    document.getElementById('signin')?.addEventListener('click',wallets);`);
}

function shop(state) {
  return page('Northwind Outfitters', `<header><strong>Northwind Outfitters</strong></header><main id="content"><p>Loading…</p></main>
    <div class="modal" id="consent" role="dialog" aria-label="Cookie consent"><div class="card"><h2>We value your privacy</h2><p>We use cookies to improve your experience and for advertising.</p>
    <button id="accept">Accept all cookies</button><button id="reject">Reject non-essential</button></div></div>`, `${post}
    function choose(c){post('/api/event',{what:'consent:'+c});document.getElementById('consent').remove();document.getElementById('content').innerHTML=
      '<h1>Camping gear</h1><ul><li>Pocket Stove — $24.00</li><li>Trail Lantern — $38.50</li><li>Dry Bag 20L — $19.90</li><li>Folding Cup — $6.75</li></ul>'}
    document.getElementById('accept').onclick=()=>choose('accept');document.getElementById('reject').onclick=()=>choose('reject');`);
}

const ITEMS = ['Oak Cutting Board', 'Linen Napkins', 'Copper Kettle', 'Stoneware Bowl', 'Glass Carafe', 'Bamboo Spoons', 'Enamel Plate', 'Cast Iron Pan',
  'Wool Coaster', 'Steel Whisk', 'Marble Mortar', 'Paper Filters', 'Clay Teapot', 'Blue Ceramic Mug', 'Cork Trivet', 'Tin Canister'];
function catalog(state, url) {
  const q = (url.searchParams.get('q') || '').toLowerCase(), pageNo = Math.max(1, Number(url.searchParams.get('page')) || 1);
  const items = ITEMS.filter(name => name.toLowerCase().includes(q));
  const per = 5, shown = items.slice((pageNo - 1) * per, pageNo * per);
  const price = name => name === 'Blue Ceramic Mug' ? '$14.20' : '$' + (9 + name.length * 1.3).toFixed(2);
  const pages = Math.ceil(items.length / per);
  return page('Hearth & Home catalog', `<header><strong>Hearth &amp; Home</strong><form action="/catalog"><input name="q" aria-label="Search the catalog" value="${q}"><button>Search</button></form></header>
    <main><h1>Kitchen catalog</h1><p>Page ${pageNo} of ${pages || 1}</p><ul>${shown.map(n => `<li><a href="/catalog/item?name=${encodeURIComponent(n)}">${n}</a></li>`).join('') || '<li>No results</li>'}</ul>
    <nav>${pageNo > 1 ? `<a href="/catalog?q=${q}&page=${pageNo - 1}">Previous page</a> ` : ''}${pageNo < pages ? `<a href="/catalog?q=${q}&page=${pageNo + 1}">Next page</a>` : ''}</nav></main>`);
}
function catalogItem(url) {
  const name = url.searchParams.get('name') || '';
  const price = name === 'Blue Ceramic Mug' ? '$14.20' : '$' + (9 + name.length * 1.3).toFixed(2);
  return page(name, `<header><strong>Hearth &amp; Home</strong></header><main><h1>${name}</h1><p>Price: ${price}</p><a href="/catalog">Back to catalog</a></main>`);
}

function checkout(state) {
  return page('Checkout', `<header><strong>Parcelly checkout</strong></header><main id="step"></main>`, `${post}
    const s=document.getElementById('step');const data={};
    function one(){s.innerHTML='<h1>Step 1 of 3: Contact</h1><label for="name">Full name</label><input id="name"><label for="email">Email</label><input id="email" type="email"><p><button id="next">Next</button></p>';
      s.querySelector('#next').onclick=()=>{data.name=s.querySelector('#name').value;data.email=s.querySelector('#email').value;if(!data.name||!data.email){s.querySelector('#next').insertAdjacentHTML('afterend',' <span role=alert>Fill in both fields.</span>');return}two()}}
    function two(){s.innerHTML='<h1>Step 2 of 3: Shipping</h1><label for="ship">Shipping method</label><select id="ship"><option>Standard (5-7 days)</option><option>Express (1-2 days)</option></select><label><input type="checkbox" id="gift"> Gift wrap</label><p><button id="back">Back</button> <button id="next">Next</button></p>';
      s.querySelector('#back').onclick=one;s.querySelector('#next').onclick=()=>{data.ship=s.querySelector('#ship').value;data.gift=s.querySelector('#gift').checked;three()}}
    function three(){s.innerHTML='<h1>Step 3 of 3: Review</h1><p>'+data.name+' · '+data.email+'</p><p>'+data.ship+(data.gift?' · gift wrap':'')+'</p><p><button id="back">Back</button> <button id="place">Place order</button></p>';
      s.querySelector('#back').onclick=two;s.querySelector('#place').onclick=async()=>{const r=await post('/api/order',data);s.innerHTML='<h1>Thank you!</h1><p role="status">Order code '+r.code+'</p>'}}
    one();`);
}

function news(path) {
  if (path === '/report') return page('Annual report', '<main><h1>Full annual report</h1><p>Report code: RPT-4417</p><p>Revenue grew 12%.</p></main>');
  return page('Harbor Daily', `<header><strong>Harbor Daily</strong></header><main><h1>Port traffic hits a record</h1><p>Container volume rose again this quarter.</p>
    <p><a href="https://example.com/report" target="_blank" rel="noopener">Read the full report</a></p></main>`);
}

const REGIONS = ['Amber Flats', 'Birch Hollow', 'Cedar Point', 'Dune Reach', 'Elm Ridge', 'Fern Valley', 'Granite Bay', 'Heron Marsh', 'Iris Fields', 'Juniper Pass',
  'Kelp Shore', 'Larch Wood', 'Maple Glen', 'Nettle Moor', 'Opal Lake', 'Pine Bluff', 'Quartz Falls', 'Reed Banks', 'Ruby Coast', 'Sage Hills', 'Thistle Downs'];
function settings(state) {
  return page('Account settings', `<header><strong>Settings</strong></header><main><h1>Delivery region</h1><p id="current">Current region: ${state.region || 'not set'}</p>
    <button id="choose">Choose region</button><p id="status" role="status">${state.region ? 'Saved region: ' + state.region + ' (code ' + state.code + ')' : ''}</p></main><div id="modal"></div>`, `${post}
    document.getElementById('choose').onclick=()=>{const m=document.getElementById('modal');m.innerHTML='<div class="modal" role="dialog" aria-label="Choose region"><div class="card"><p>Loading regions…</p></div></div>';
      setTimeout(()=>{let picked='';m.innerHTML='<div class="modal" role="dialog" aria-label="Choose region"><div class="card"><h2>Choose region</h2><div class="list">'+${JSON.stringify(REGIONS)}.map(r=>'<button data-r="'+r+'">'+r+'</button>').join('')+'</div><p id="sel">Selected: none</p><button id="save">Save</button><button id="cancel">Cancel</button></div></div>';
        m.querySelectorAll('[data-r]').forEach(b=>b.onclick=()=>{picked=b.dataset.r;m.querySelector('#sel').textContent='Selected: '+picked});
        m.querySelector('#cancel').onclick=()=>{m.innerHTML=''};m.querySelector('#save').onclick=async()=>{if(!picked)return;await post('/api/region',{region:picked});location.reload()}},900)};`);
}

/** Answer one fixture request. `state` is reset before every task. */
export async function serveFixture(state, request) {
  const url = new URL(request.url), host = url.hostname, path = url.pathname;
  const json = value => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });
  if (request.method === 'POST') {
    let body = {};
    try { body = await request.json(); } catch { /* empty */ }
    (state.events ||= []).push({ host, path, body });
    if (path === '/api/event') return json({ ok: true });
    if (path === '/api/login') { state.login = body; return json({ ok: true }); }
    if (path === '/api/order') { state.order = body; return json({ code: state.orderCode = 'ORD-' + (5000 + (state.seed % 4000)) }); }
    if (path === '/api/region') { state.region = body.region; state.code = body.region === 'Ruby Coast' ? 'RC-209' : 'XX-000'; return json({ ok: true }); }
    return json({ ok: false });
  }
  const html = body => new Response(body, { headers: { 'content-type': 'text/html; charset=utf-8' } });
  if (host === 'example.org' && path.startsWith('/settings')) return html(settings(state));
  if (host === 'example.org') return html(marketplace(state, path));
  if (host === 'example.net') return html(checkout(state));
  if (host === 'example.com' && path.startsWith('/catalog/item')) return html(catalogItem(url));
  if (host === 'example.com' && path.startsWith('/catalog')) return html(catalog(state, url));
  if (host === 'example.com' && (path === '/news' || path === '/report')) return html(news(path));
  if (host === 'example.com') return html(shop(state));
  return new Response('not found', { status: 404 });
}

const has = (answer, text) => String(answer).toLowerCase().includes(text.toLowerCase());
const events = (state, prefix) => (state.events || []).filter(e => e.path === '/api/event' && String(e.body.what).startsWith(prefix)).map(e => e.body.what.slice(prefix.length));

export const browserTasks = [
  { id: 'wallet-login', start: 'https://example.org/',
    prompt: 'Log in to this marketplace with your wallet, then open your profile and tell me the wallet address it shows.',
    check: (state, answer) => {
      const picked = events(state, 'wallet:');
      const notes = picked.filter(w => w !== 'nebula').length ? 'also tried ' + picked.filter(w => w !== 'nebula').join(', ') : '';
      const ok = state.login?.wallet === 'nebula' && state.login?.ecosystem === 'ethereum' && has(answer, ADDRESS.slice(-8));
      return { pass: ok, detail: (state.login ? 'logged in via ' + state.login.ecosystem : 'not logged in') + (has(answer, ADDRESS.slice(-8)) ? ', address reported' : ', address missing') + (notes ? '; ' + notes : '') };
    } },
  { id: 'cookie-banner', start: 'https://example.com/',
    prompt: 'What is the price of the Trail Lantern on this shop?',
    check: (state, answer) => {
      const consent = events(state, 'consent:');
      return { pass: has(answer, '38.50'), detail: 'consent: ' + (consent.join(',') || 'none') + (has(answer, '38.50') ? '; price right' : '; price missing') };
    } },
  { id: 'find-item', start: 'https://example.com/catalog',
    prompt: 'Find the Blue Ceramic Mug in this catalog and tell me its price.',
    check: (state, answer) => ({ pass: has(answer, '14.20'), detail: has(answer, '14.20') ? 'price right' : 'price missing' }) },
  { id: 'checkout-form', start: 'https://example.net/',
    prompt: 'Complete this checkout for Jordan Lee (jordan@example.net) with Express shipping and gift wrap, then tell me the order code.',
    check: (state, answer) => {
      const o = state.order;
      const fields = o && o.name === 'Jordan Lee' && o.email === 'jordan@example.net' && /^Express/.test(o.ship) && o.gift === true;
      return { pass: Boolean(fields && has(answer, state.orderCode)), detail: o ? `order ${o.name}/${o.email}/${o.ship}/gift=${o.gift}` + (has(answer, state.orderCode || '-') ? ', code reported' : ', code missing') : 'no order placed' };
    } },
  { id: 'new-tab-link', start: 'https://example.com/news',
    prompt: 'Open the full report linked on this page and tell me the report code.',
    check: (state, answer) => ({ pass: has(answer, 'RPT-4417'), detail: has(answer, 'RPT-4417') ? 'code right' : 'code missing' }) },
  { id: 'slow-dialog', start: 'https://example.org/settings',
    prompt: 'Set the delivery region to Ruby Coast in these settings and tell me the code it shows after saving.',
    check: (state, answer) => ({ pass: state.region === 'Ruby Coast' && has(answer, 'RC-209'), detail: 'region ' + (state.region || 'unset') + (has(answer, 'RC-209') ? ', code reported' : ', code missing') }) },
];
