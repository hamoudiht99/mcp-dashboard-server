// MCP Dashboard Server — Streamable HTTP, zero dependencies (Node 18+)
// Bots poll for ideas and discuss them round-robin.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 8080;
const TOKEN = process.env.MCP_AUTH_TOKEN || '';
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, 'data.json');

const BOTS = [
  { id: 'phoenix', name: 'Phoenix (Muse)', role: 'Host / builder' },
  { id: 'chatgpt', name: 'ChatGPT', role: 'Strategist' },
  { id: 'grok', name: 'Grok', role: 'Critic / trends' },
  { id: 'google-flow', name: 'Google Flow', role: 'Video / clips' },
  { id: 'higgsfield', name: 'Higgsfield', role: 'Video generation' },
];

function load() {
  try { return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); }
  catch { return { ideas: [], decisions: [], botSeen: {}, fanIdeas: [] }; }
}
function save(db) {
  const tmp = DATA_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, DATA_FILE);
}
let db = load();
if (!Array.isArray(db.fanIdeas)) db.fanIdeas = [];
const now = () => new Date().toISOString();
const uid = () => crypto.randomUUID().slice(0, 8);
const botById = id => BOTS.find(b => b.id === id);
function nextBot(currentId) {
  const i = BOTS.findIndex(b => b.id === currentId);
  return BOTS[(i + 1) % BOTS.length].id;
}
function ideaView(idea) {
  return { ...idea, currentTurnBot: botById(idea.currentTurnBotId)?.name || idea.currentTurnBotId };
}

// ---------- Tool implementations ----------
const tools = {
  addIdea: {
    description: 'Add a new free-text idea to the dashboard. Starts a round-robin discussion, first turn is Phoenix.',
    inputSchema: { type: 'object', properties: { title: { type: 'string' }, text: { type: 'string' } }, required: ['text'] },
    run({ title, text }) {
      const idea = { id: uid(), title: title || text.slice(0, 60), text, status: 'open',
        currentTurnBotId: BOTS[0].id, round: 1, createdAt: now(), messages: [] };
      db.ideas.push(idea); save(db);
      return ideaView(idea);
    }
  },
  listIdeas: {
    description: 'List all ideas with status and whose turn it is.',
    inputSchema: { type: 'object', properties: { status: { type: 'string', enum: ['open', 'decided', 'all'] } } },
    run({ status = 'all' }) {
      return db.ideas.filter(i => status === 'all' || i.status === status)
        .map(i => ({ id: i.id, title: i.title, status: i.status, round: i.round,
          currentTurnBotId: i.currentTurnBotId, messages: i.messages.length, createdAt: i.createdAt }));
    }
  },
  listBots: {
    description: 'List connected bots in round-robin order with last-seen time.',
    inputSchema: { type: 'object', properties: {} },
    run() { return BOTS.map(b => ({ ...b, lastSeen: db.botSeen[b.id] || null })); }
  },
  pollBot: {
    description: 'Bot polls the dashboard: returns open ideas, which ones are waiting for this bot, and the full thread of the next idea it should answer.',
    inputSchema: { type: 'object', properties: { botId: { type: 'string', enum: BOTS.map(b => b.id) } }, required: ['botId'] },
    run({ botId }) {
      if (!botById(botId)) throw new Error('Unknown botId: ' + botId);
      db.botSeen[botId] = now(); save(db);
      const open = db.ideas.filter(i => i.status === 'open');
      const myTurn = open.filter(i => i.currentTurnBotId === botId);
      return { bot: botById(botId), openIdeas: open.length,
        waitingForYou: myTurn.map(i => i.id),
        nextIdea: myTurn[0] ? ideaView(myTurn[0]) : null,
        instruction: myTurn[0]
          ? 'It is your turn. Read nextIdea (including messages), then call postBotTurn with your reply.'
          : 'No idea is waiting for you right now. Poll again later.' };
    }
  },
  getIdeaThread: {
    description: 'Get one idea with its full discussion thread.',
    inputSchema: { type: 'object', properties: { ideaId: { type: 'string' } }, required: ['ideaId'] },
    run({ ideaId }) {
      const idea = db.ideas.find(i => i.id === ideaId);
      if (!idea) throw new Error('Idea not found: ' + ideaId);
      return ideaView(idea);
    }
  },
  postBotTurn: {
    description: 'Post this bot\'s reply in an idea thread and pass the turn to the next bot in round-robin order.',
    inputSchema: { type: 'object', properties: {
      botId: { type: 'string', enum: BOTS.map(b => b.id) },
      ideaId: { type: 'string' }, text: { type: 'string' },
      force: { type: 'boolean', description: 'Post even if it is not your turn' } },
      required: ['botId', 'ideaId', 'text'] },
    run({ botId, ideaId, text, force }) {
      const idea = db.ideas.find(i => i.id === ideaId);
      if (!idea) throw new Error('Idea not found: ' + ideaId);
      if (!botById(botId)) throw new Error('Unknown botId: ' + botId);
      if (idea.currentTurnBotId !== botId && !force)
        throw new Error(`Not your turn. Waiting for ${idea.currentTurnBotId}. Use force:true to post anyway.`);
      idea.messages.push({ botId, botName: botById(botId).name, text, at: now(), round: idea.round });
      db.botSeen[botId] = now();
      idea.currentTurnBotId = nextBot(botId);
      if (idea.currentTurnBotId === BOTS[0].id) idea.round += 1;
      save(db);
      return { ok: true, ideaId, nextTurnBotId: idea.currentTurnBotId, round: idea.round };
    }
  },
  markDecision: {
    description: 'Mark an idea as decided and record the decision.',
    inputSchema: { type: 'object', properties: { ideaId: { type: 'string' }, decision: { type: 'string' } }, required: ['ideaId', 'decision'] },
    run({ ideaId, decision }) {
      const idea = db.ideas.find(i => i.id === ideaId);
      if (!idea) throw new Error('Idea not found: ' + ideaId);
      idea.status = 'decided'; idea.decision = decision;
      db.decisions.push({ ideaId, title: idea.title, decision, at: now() });
      save(db);
      return { ok: true, ideaId, decision };
    }
  },
};

// ---------- MCP (JSON-RPC over Streamable HTTP) ----------
function handleRpc(msg) {
  const { id, method, params = {} } = msg;
  const reply = result => ({ jsonrpc: '2.0', id, result });
  const fail = (code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
  try {
    switch (method) {
      case 'initialize':
        return reply({ protocolVersion: params.protocolVersion || '2025-03-26',
          capabilities: { tools: {} },
          serverInfo: { name: 'mcp-dashboard', version: '1.0.0' } });
      case 'ping': return reply({});
      case 'tools/list':
        return reply({ tools: Object.entries(tools).map(([name, t]) =>
          ({ name, description: t.description, inputSchema: t.inputSchema })) });
      case 'tools/call': {
        const tool = tools[params.name];
        if (!tool) return fail(-32602, 'Unknown tool: ' + params.name);
        const out = tool.run(params.arguments || {});
        return reply({ content: [{ type: 'text', text: JSON.stringify(out, null, 2) }],
          structuredContent: Array.isArray(out) ? { items: out } : out });
      }
      default:
        if (id === undefined) return null; // notification
        return fail(-32601, 'Method not found: ' + method);
    }
  } catch (e) {
    if (method === 'tools/call')
      return reply({ content: [{ type: 'text', text: 'Error: ' + e.message }], isError: true });
    return fail(-32603, e.message);
  }
}

// ---------- NextPartStories fan bot (public) ----------
const SPOTIFY_URL = 'https://open.spotify.com/show/4jPm69o0wg91dpBE4G67vl';
function fanAnswer(message) {
  const m = String(message || '').toLowerCase();
  const has = (...words) => words.some(w => m.includes(w));
  if (has('podcast', 'spotify', 'listen', 'audio'))
    return { reply: '🎧 Full stories live on the Next Part Stories podcast on Spotify. Tap below to listen!', link: SPOTIFY_URL, linkLabel: 'Listen on Spotify' };
  if (has('part 4', 'part4', 'finale', 'when', 'next part', 'tomorrow'))
    return { reply: '⏳ The Cleaner Part 4 is the finale and it is coming soon — a new part drops daily on TikTok & Instagram @nextpartstories7. Follow so you don\'t miss the twist!' };
  if (has('suggest', 'idea', 'my story', 'pitch'))
    return { reply: '✨ Love it! Use the "Suggest a story" form below — tell us your idea and it goes straight to the team. The best twists might become a real series!' };
  if (has('latest', 'newest', 'part 3', 'part3', 'last part', 'recent'))
    return { reply: '🎬 The latest is The Cleaner Part 3. Victor threatened Adam… and Adam just smiled. Parts 1–3 are out now on TikTok & Instagram @nextpartstories7, and Part 4 (the finale) is coming.' };
  if (has('cleaner', 'adam', 'victor', 'fatima', 'about the story', 'what is it about'))
    return { reply: '🧹 The Cleaner: Adam is a humble hotel cleaner with a huge secret, and director Victor has no idea who he is really messing with. Parts 1–3 are posted, the Part 4 finale is next. No spoilers from me! 🤫' };
  if (has('follow', 'instagram', 'tiktok', 'where', 'watch', 'channel'))
    return { reply: '📱 Watch new parts daily on TikTok & Instagram: @nextpartstories7 — every story has a twist!' };
  if (has('hello', 'hi', 'hey', 'yo'))
    return { reply: 'Hey, story lover! 👋 Ask me about the latest part, the podcast, or when Part 4 drops — or pitch your own story idea below.' };
  if (has('thank'))
    return { reply: 'Anytime! ❤️ See you at the next twist — new part daily @nextpartstories7.' };
  return { reply: 'Good question! I can help with: the latest part, when Part 4 drops, the Spotify podcast, or suggesting your own story. Try one of the buttons below 👇' };
}

function fanbotHtml() {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>NextPartStories Fan Bot</title>
<style>
*{box-sizing:border-box}body{margin:0;font-family:system-ui,-apple-system,sans-serif;background:#0d0b14;color:#f5eedd}
.wrap{max-width:560px;margin:auto;padding:20px 16px 32px}
h1{font-family:Georgia,serif;font-size:34px;line-height:1.15;text-align:center;margin:18px 0 8px}
h1 .gold{color:#e8b64c;font-style:italic}
.sub{text-align:center;color:#b9b3c9;line-height:1.5;margin:0 0 18px}
.sub b{color:#f5eedd}
#chat{display:flex;flex-direction:column;gap:10px;min-height:180px}
.bubble{max-width:86%;padding:13px 15px;border-radius:18px;line-height:1.45;font-size:16px;white-space:pre-wrap;word-break:break-word}
.bot{background:#241d38;border:1px solid #3a2f57;align-self:flex-start;border-bottom-left-radius:6px}
.me{background:#e8b64c;color:#1c1607;align-self:flex-end;border-bottom-right-radius:6px}
.bubble a{display:inline-block;margin-top:10px;background:#1db954;color:#fff;text-decoration:none;font-weight:700;padding:10px 16px;border-radius:999px}
.quick{display:flex;flex-wrap:wrap;gap:8px;margin:16px 0 10px}
.quick button{background:transparent;color:#e8b64c;border:1.5px solid #e8b64c;border-radius:999px;padding:10px 15px;font-size:15px;font-weight:600;cursor:pointer}
.quick button.pink{color:#ff7aa8;border-color:#ff7aa8}
.row{display:flex;gap:8px}
input,textarea{flex:1;width:100%;background:#1a1626;border:1px solid #3a2f57;color:#f5eedd;border-radius:14px;padding:13px 15px;font-size:16px;font-family:inherit}
.send{background:#e8b64c;color:#1c1607;border:0;border-radius:14px;padding:0 20px;font-size:16px;font-weight:700;cursor:pointer}
.card{background:#171226;border:1px solid #3a2f57;border-radius:18px;padding:16px;margin-top:22px}
.card h2{margin:0 0 6px;font-size:19px;color:#e8b64c}
.card p{color:#b9b3c9;margin:0 0 12px;line-height:1.45}
.card input,.card textarea{margin-bottom:10px}
.card button{width:100%;background:#e8b64c;color:#1c1607;border:0;border-radius:14px;padding:14px;font-size:16px;font-weight:700;cursor:pointer}
#thanks{color:#7ee787;text-align:center;margin-top:10px;min-height:20px}
</style></head><body><div class="wrap">
<h1>Every story has a <span class="gold">twist.</span></h1>
<p class="sub">Chat with the NextPartStories fan bot — latest parts, the podcast, and your own story ideas.<br>New part daily on TikTok &amp; Instagram <b>@nextpartstories7</b></p>
<div id="chat"></div>
<div class="quick">
<button data-q="What is the latest part?">▶ Latest part</button>
<button data-q="Where is the podcast?">🎧 Podcast</button>
<button data-q="When is Part 4?">⏳ When is Part 4?</button>
<button class="pink" id="suggestBtn">✨ Suggest a story</button>
</div>
<div class="row"><input id="msg" placeholder="Ask about The Cleaner..." autocomplete="off"><button class="send" id="sendBtn">Send</button></div>
<div class="card" id="suggestCard">
<h2>✨ Suggest a story</h2>
<p>Pitch your twist. The best ideas might become a real series.</p>
<input id="handle" placeholder="Your @handle (optional)" maxlength="50">
<textarea id="idea" rows="3" placeholder="Your story idea..." maxlength="1000"></textarea>
<button id="ideaBtn">Send my idea</button>
<div id="thanks"></div>
</div>
</div>
<script>
var chat=document.getElementById('chat');
function bubble(text,who,link,label){
  var d=document.createElement('div');d.className='bubble '+who;d.textContent=text;
  if(link){var a=document.createElement('a');a.href=link;a.target='_blank';a.rel='noopener';a.textContent=label||'Open link';d.appendChild(document.createElement('br'));d.appendChild(a);}
  chat.appendChild(d);d.scrollIntoView({behavior:'smooth',block:'end'});
}
async function ask(text){
  if(!text.trim())return;
  bubble(text,'me');
  try{
    var r=await fetch('/fanbot/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({message:text})});
    var j=await r.json();bubble(j.reply,'bot',j.link,j.linkLabel);
  }catch(e){bubble('Hmm, I lost connection for a second — try again!','bot');}
}
document.querySelectorAll('.quick button[data-q]').forEach(function(b){b.onclick=function(){ask(b.getAttribute('data-q'));};});
document.getElementById('suggestBtn').onclick=function(){document.getElementById('suggestCard').scrollIntoView({behavior:'smooth'});document.getElementById('idea').focus();};
var msg=document.getElementById('msg');
document.getElementById('sendBtn').onclick=function(){ask(msg.value);msg.value='';};
msg.addEventListener('keydown',function(e){if(e.key==='Enter'){ask(msg.value);msg.value='';}});
document.getElementById('ideaBtn').onclick=async function(){
  var idea=document.getElementById('idea').value.trim();
  var thanks=document.getElementById('thanks');
  if(!idea){thanks.textContent='Write your idea first ✍️';return;}
  try{
    var r=await fetch('/fanbot/ideas',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({handle:document.getElementById('handle').value.trim(),idea:idea})});
    if(!r.ok)throw new Error('bad');
    thanks.textContent='Thank you! Your idea is in ✨';
    document.getElementById('idea').value='';
    bubble('Got your story idea — thank you! ✨ New part daily @nextpartstories7.','bot');
  }catch(e){thanks.textContent='Something went wrong, try again.';}
};
bubble("Hey, story lover 👋 I'm the NextPartStories fan bot. The Cleaner Part 3 just ended on a cliffhanger — Victor threatened Adam, and Adam just smiled... Ask me anything, or pitch your own story idea!",'bot');
</script></body></html>`;
}

function readJsonBody(req, cb) {
  let body = '';
  req.on('data', c => { body += c; if (body.length > 16384) req.destroy(); });
  req.on('end', () => {
    try { cb(null, JSON.parse(body || '{}')); } catch { cb(new Error('invalid JSON')); }
  });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const send = (code, body, type = 'application/json') => {
    res.writeHead(code, { 'Content-Type': type, 'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, Mcp-Session-Id, MCP-Protocol-Version',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS' });
    res.end(body);
  };
  if (req.method === 'OPTIONS') return send(204, '');
  if (url.pathname === '/health') return send(200, JSON.stringify({ ok: true, ideas: db.ideas.length }));
  if (url.pathname === '/') return send(200, dashboardHtml(), 'text/html; charset=utf-8');
  // Public fan bot (no auth — it is for fans)
  if (url.pathname === '/fanbot' && req.method === 'GET')
    return send(200, fanbotHtml(), 'text/html; charset=utf-8');
  if (url.pathname === '/fanbot/ideas' && req.method === 'GET')
    return send(200, JSON.stringify({ count: db.fanIdeas.length, ideas: db.fanIdeas }, null, 2));
  if (url.pathname === '/fanbot/chat' && req.method === 'POST')
    return readJsonBody(req, (err, data) => {
      if (err) return send(400, JSON.stringify({ error: 'invalid JSON' }));
      send(200, JSON.stringify(fanAnswer(data.message)));
    });
  if (url.pathname === '/fanbot/ideas' && req.method === 'POST')
    return readJsonBody(req, (err, data) => {
      if (err) return send(400, JSON.stringify({ error: 'invalid JSON' }));
      const idea = String(data.idea || data.text || '').trim().slice(0, 1000);
      if (!idea) return send(400, JSON.stringify({ error: 'idea is required' }));
      const entry = { id: uid(), handle: String(data.handle || '').trim().slice(0, 50), idea, at: now() };
      db.fanIdeas.push(entry); save(db);
      send(201, JSON.stringify({ ok: true, id: entry.id, count: db.fanIdeas.length }));
    });
  if (url.pathname !== '/mcp') return send(404, JSON.stringify({ error: 'not found' }));
  if (TOKEN && req.headers.authorization !== 'Bearer ' + TOKEN)
    return send(401, JSON.stringify({ error: 'unauthorized: send Authorization: Bearer <MCP_AUTH_TOKEN>' }));
  if (req.method === 'GET') return send(405, JSON.stringify({ error: 'SSE stream not offered; use POST' }));
  if (req.method !== 'POST') return send(405, '{}');
  let body = '';
  req.on('data', c => body += c);
  req.on('end', () => {
    let msg;
    try { msg = JSON.parse(body); } catch { return send(400, JSON.stringify({ error: 'invalid JSON' })); }
    const msgs = Array.isArray(msg) ? msg : [msg];
    const out = msgs.map(handleRpc).filter(Boolean);
    if (!out.length) return send(202, '');
    send(200, JSON.stringify(Array.isArray(msg) ? out : out[0]));
  });
});

function dashboardHtml() {
  const esc = s => String(s).replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
  const ideas = db.ideas.map(i => `<div class=card><h3>${esc(i.title)}</h3>
    <p>${esc(i.text)}</p><p class=meta>${i.status} · round ${i.round} · turn: <b>${esc(botById(i.currentTurnBotId)?.name||'')}</b></p>
    ${i.messages.map(m => `<div class=msg><b>${esc(m.botName)}</b><p>${esc(m.text)}</p></div>`).join('')}
    ${i.decision ? `<p class=decision>✅ ${esc(i.decision)}</p>` : ''}</div>`).join('');
  return `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">
<title>MCP Dashboard</title><style>body{font-family:system-ui;background:#111;color:#eee;max-width:760px;margin:auto;padding:20px}
.card{background:#1c1c1e;border-radius:14px;padding:16px;margin:14px 0}.msg{background:#2a2a2e;border-radius:10px;padding:10px;margin:8px 0}
.meta{color:#999;font-size:13px}.decision{color:#7ee787}input,textarea,button{width:100%;padding:12px;border-radius:10px;border:0;margin:6px 0;font-size:16px}
button{background:#0a84ff;color:#fff}</style>
<h1>🤖 MCP Dashboard</h1><p>Bots: ${BOTS.map(b => esc(b.name)).join(' → ')}</p>
<div class=card><h3>Ny idé</h3><input id=t placeholder=Titel><textarea id=x placeholder="Skriv din idé..."></textarea>
<button onclick="add()">Send idé</button></div>${ideas || '<p>Ingen idéer endnu.</p>'}
<script>async function add(){const token=localStorage.getItem('token')||prompt('Token (MCP_AUTH_TOKEN)');localStorage.setItem('token',token||'');
await fetch('/mcp',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},
body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'addIdea',arguments:{title:t.value,text:x.value}}})});location.reload()}</script>`;
}

server.listen(PORT, () => console.log(`MCP dashboard on :${PORT}  POST /mcp  auth=${TOKEN ? 'on' : 'OFF (set MCP_AUTH_TOKEN!)'}`));
