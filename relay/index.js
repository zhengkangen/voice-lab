'use strict';
// voice-lab relay (Alibaba Function Compute, Web function, Node.js 20+, no dependencies).
//
// The browser cannot call the Model Studio WebRTC endpoint itself (CORS, and the API key must
// stay off the page). This relay does two things, both behind the shared secret:
//   POST /sdp     take the page's WebRTC offer SDP, forward it with the API key, return the answer SDP.
//                 Audio then flows phone <-> Alibaba directly; it does not pass through here.
//   POST /search  {"q": "..."} -> ask a text model with web search (enable_search) for a short spoken
//                 answer, return {"answer": "..."}. Used by the voice assistant's web_search tool,
//                 because the realtime model cannot use tools and its own web search at the same time.
//
// Environment variables (set in the Function Compute console, never in code):
//   DASHSCOPE_API_KEY  Model Studio API key (Beijing)
//   WORKSPACE_ID       Model Studio workspace id, e.g. ws-xxxx / llm-xxxx (Beijing)
//   RELAY_SECRET       shared secret, at least 16 characters; the page sends it as x-relay-secret
// Optional:
//   ALLOWED_ORIGIN     comma-separated page origins (default https://zhengkangen.github.io)
//   MODEL              default qwen3.8-omni-flash-realtime
//   SEARCH_MODEL       default qwen3.8-flash (the API key must be allowed to use it)
//   UPSTREAM_BASE      local tests only (points at a mock server)

const http = require('http');
const crypto = require('crypto');

const PORT = Number(process.env.FC_SERVER_PORT || process.env.PORT || 9000);
const API_KEY = process.env.DASHSCOPE_API_KEY || '';
const WORKSPACE_ID = (process.env.WORKSPACE_ID || '').trim();
const RELAY_SECRET = (process.env.RELAY_SECRET || '').trim();   // tolerate stray spaces from copy-paste
const MODEL = process.env.MODEL || 'qwen3.8-omni-flash-realtime';
const SEARCH_MODEL = process.env.SEARCH_MODEL || 'qwen3.8-flash';
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGIN || 'https://zhengkangen.github.io')
  .split(',').map(s => s.trim()).filter(Boolean);
const UPSTREAM_BASE = process.env.UPSTREAM_BASE ||
  (/^[a-z0-9-]{3,64}$/i.test(WORKSPACE_ID) ? `https://${WORKSPACE_ID}.cn-beijing.maas.aliyuncs.com` : '');

const MAX_BODY = 64 * 1024;          // an offer SDP is a few KB
const UPSTREAM_TIMEOUT_MS = 15000;
const LIMIT_WINDOW_MS = 10 * 60 * 1000;
const LIMIT_MAX = 60;                // SDP exchanges per instance per 10 minutes
const SEARCH_MAX = 60;               // searches per instance per 10 minutes
const SEARCH_TIMEOUT_MS = 25000;
const STARTED_AT = Date.now();
let recent = [], searches = [];

function configured() {
  return Boolean(API_KEY && UPSTREAM_BASE && RELAY_SECRET.length >= 16);
}

function secretOk(given) {
  if (!given || !RELAY_SECRET) return false;
  const a = crypto.createHash('sha256').update(String(given).trim()).digest();
  const b = crypto.createHash('sha256').update(RELAY_SECRET).digest();
  return crypto.timingSafeEqual(a, b);
}

function cors(req, res) {
  const origin = req.headers.origin;
  if (origin && ALLOWED_ORIGINS.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'content-type, x-relay-secret');
    res.setHeader('Access-Control-Expose-Headers', 'x-upstream-ms, x-relay-uptime-ms');
    res.setHeader('Access-Control-Max-Age', '600');
  }
  return !origin || ALLOWED_ORIGINS.includes(origin);
}

function send(res, status, body, type = 'text/plain; charset=utf-8') {
  res.statusCode = status;
  res.setHeader('Content-Type', type);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('x-relay-uptime-ms', String(Date.now() - STARTED_AT));
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const tooLarge = () => Object.assign(new Error('body too large'), { status: 413 });
    if (Number(req.headers['content-length'] || 0) > MAX_BODY) { req.resume(); reject(tooLarge()); return; }
    const chunks = [];
    let size = 0, over = false;
    req.on('data', c => {
      if (over) return;                       // keep draining so the 413 reply can be delivered
      size += c.length;
      if (size > MAX_BODY) { over = true; reject(tooLarge()); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function log(req, status, extra = '') {
  // One line per request. Never log the secret, the key or the SDP.
  console.log(`${new Date().toISOString()} ${req.method} ${req.url.split('?')[0]} ${status} ${extra}`.trim());
}

async function handleSdp(req, res) {
  if (!configured()) { send(res, 500, 'relay not configured'); return log(req, 500, 'not configured'); }
  if (!secretOk(req.headers['x-relay-secret'])) { send(res, 401, 'unauthorized'); return log(req, 401); }

  const now = Date.now();
  recent = recent.filter(t => now - t < LIMIT_WINDOW_MS);
  if (recent.length >= LIMIT_MAX) { send(res, 429, 'too many sessions, try again later'); return log(req, 429); }

  if (!String(req.headers['content-type'] || '').toLowerCase().includes('application/sdp')) {
    send(res, 415, 'content-type must be application/sdp'); return log(req, 415);
  }
  let offer;
  try { offer = await readBody(req); } catch (e) { send(res, e.status || 400, e.message); return log(req, e.status || 400); }
  if (!offer.startsWith('v=0')) { send(res, 400, 'body is not an SDP offer'); return log(req, 400, 'bad sdp'); }
  recent.push(now);

  const url = `${UPSTREAM_BASE}/api/v1/webrtc/realtime?model=${encodeURIComponent(MODEL)}`;
  const t0 = Date.now();
  let upstream, text;
  try {
    upstream = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${API_KEY}`, 'Content-Type': 'application/sdp' },
      body: offer,
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
    text = await upstream.text();
  } catch (e) {
    send(res, 502, `upstream unreachable: ${e.name}`); return log(req, 502, e.name);
  }
  const ms = Date.now() - t0;
  res.setHeader('x-upstream-ms', String(ms));
  if (upstream.ok) {
    send(res, 200, text, 'application/sdp');
  } else {
    // Pass the upstream error through (it carries a code and request_id, no secrets), shortened.
    send(res, upstream.status, `upstream ${upstream.status}: ${text.slice(0, 500)}`);
  }
  log(req, upstream.status, `upstream ${ms}ms`);
}

function bjDate() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short' })
    .format(new Date());
}

async function handleSearch(req, res) {
  if (!configured()) { send(res, 500, 'relay not configured'); return log(req, 500, 'not configured'); }
  if (!secretOk(req.headers['x-relay-secret'])) { send(res, 401, 'unauthorized'); return log(req, 401); }
  const now = Date.now();
  searches = searches.filter(t => now - t < LIMIT_WINDOW_MS);
  if (searches.length >= SEARCH_MAX) { send(res, 429, 'too many searches, try again later'); return log(req, 429); }
  if (!String(req.headers['content-type'] || '').toLowerCase().includes('application/json')) {
    send(res, 415, 'content-type must be application/json'); return log(req, 415);
  }
  let q;
  try { q = String(JSON.parse(await readBody(req)).q || '').trim(); } catch (e) { send(res, e.status || 400, 'bad request'); return log(req, e.status || 400); }
  if (!q || q.length > 300) { send(res, 400, 'q must be 1-300 characters'); return log(req, 400, 'bad q'); }
  searches.push(now);

  const body = {
    model: SEARCH_MODEL,
    messages: [
      { role: 'system', content: `你在为一个中文语音助手查资料，今天是 ${bjDate()}（北京时间）。根据联网搜索结果，给出能直接念出来的简短答案：` +
          '3 句以内，先说结论，带上关键数字、单位和日期；不要列表、链接、Markdown 和表情。查不到或结果不可靠就直说。' },
      { role: 'user', content: q },
    ],
    enable_search: true,
    search_options: { forced_search: true, search_strategy: 'turbo', enable_search_extension: true },
    enable_thinking: false,
    max_tokens: 400,
    temperature: 0.3,
  };
  const t0 = Date.now();
  let upstream, text;
  try {
    upstream = await fetch(`${UPSTREAM_BASE}/compatible-mode/v1/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
    });
    text = await upstream.text();
  } catch (e) {
    send(res, 502, `upstream unreachable: ${e.name}`); return log(req, 502, 'search ' + e.name);
  }
  const ms = Date.now() - t0;
  res.setHeader('x-upstream-ms', String(ms));
  if (!upstream.ok) { send(res, upstream.status, `upstream ${upstream.status}: ${text.slice(0, 500)}`); return log(req, upstream.status, `search upstream ${ms}ms`); }
  let answer = '';
  try { answer = String(JSON.parse(text).choices[0].message.content || '').trim(); } catch (e) {}
  if (!answer) { send(res, 502, 'empty answer from upstream'); return log(req, 502, 'search empty'); }
  send(res, 200, JSON.stringify({ answer: answer.slice(0, 1200), ms }), 'application/json');
  log(req, 200, `search ${ms}ms`);   // never log the query or the answer
}

const server = http.createServer(async (req, res) => {
  try {
    const allowed = cors(req, res);
    const path = req.url.split('?')[0].replace(/\/+$/, '') || '/';
    if (req.method === 'OPTIONS') {
      send(res, allowed ? 204 : 403, ''); return log(req, allowed ? 204 : 403);
    }
    if (!allowed) { send(res, 403, 'origin not allowed'); return log(req, 403, 'origin'); }
    if (req.method === 'GET' && (path === '/health' || path === '/')) {
      send(res, 200, JSON.stringify({ ok: true, configured: configured(), model: MODEL }), 'application/json');
      return log(req, 200);
    }
    if (req.method === 'POST' && path === '/sdp') return await handleSdp(req, res);
    if (req.method === 'POST' && path === '/search') return await handleSearch(req, res);
    send(res, 404, 'not found'); log(req, 404);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) send(res, 500, 'internal error');
  }
});

server.listen(PORT, () => console.log(`voice-lab relay on :${PORT}, configured=${configured()}, model=${MODEL}`));
