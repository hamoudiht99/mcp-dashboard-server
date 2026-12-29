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
  catch { return { ideas: [], decisions: [], botSeen: {} }; }
}
function save(db) {
  const tmp = DATA_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, DATA_FILE);
}
let db = load();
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
