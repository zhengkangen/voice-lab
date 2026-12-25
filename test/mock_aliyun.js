'use strict';
// Local stand-in for the Model Studio WebRTC endpoint, for tests only.
// POST /api/v1/webrtc/realtime  <- relay forwards the offer here (checks key + content type)
// GET  /offer                   <- fake-model.html picks the offer up
// POST /answer                  <- fake-model.html returns its answer; the relay request then completes
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.MOCK_PORT || 9100);
const EXPECTED_KEY = process.env.MOCK_KEY || 'test-key';
let pendingOffer = null;
let answerWaiter = null;
const seen = [], searchSeen = [];

function body(req) {
  return new Promise(r => { const c = []; req.on('data', d => c.push(d)); req.on('end', () => r(Buffer.concat(c).toString('utf8'))); });
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (req.method === 'GET' && url.pathname === '/fake-model.html') {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.end(fs.readFileSync(path.join(__dirname, 'fake-model.html')));
  }
  if (req.method === 'POST' && url.pathname === '/api/v1/webrtc/realtime') {
    seen.push({ model: url.searchParams.get('model'), auth: req.headers.authorization === `Bearer ${EXPECTED_KEY}`, type: req.headers['content-type'] });
    if (req.headers.authorization !== `Bearer ${EXPECTED_KEY}`) {
      res.statusCode = 401; return res.end('{"code":"InvalidApiKey","message":"Invalid API-key provided."}');
    }
    pendingOffer = await body(req);
    const answer = await new Promise(resolve => {
      answerWaiter = resolve;
      setTimeout(() => resolve(null), 20000);
    });
    if (!answer) { res.statusCode = 504; return res.end('no answer'); }
    res.setHeader('Content-Type', 'application/sdp');
    return res.end(answer);
  }
  if (req.method === 'POST' && url.pathname === '/compatible-mode/v1/chat/completions') {
    const b = JSON.parse(await body(req));
    searchSeen.push({ auth: req.headers.authorization === `Bearer ${EXPECTED_KEY}`, body: b });
    if (req.headers.authorization !== `Bearer ${EXPECTED_KEY}`) { res.statusCode = 401; return res.end('{"code":"InvalidApiKey"}'); }
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: '明天上海小雨转阴，8 到 12 度，出门带伞。' } }] }));
  }
  if (req.method === 'GET' && url.pathname === '/seen-search') {
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify(searchSeen));
  }
  if (req.method === 'GET' && url.pathname === '/offer') {
    if (!pendingOffer) { res.statusCode = 204; return res.end(); }
    const sdp = pendingOffer; pendingOffer = null;
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify({ sdp }));
  }
  if (req.method === 'POST' && url.pathname === '/answer') {
    const a = await body(req);
    if (answerWaiter) { answerWaiter(a); answerWaiter = null; }
    return res.end('ok');
  }
  if (req.method === 'GET' && url.pathname === '/seen') {
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify(seen));
  }
  res.statusCode = 404; res.end('not found');
}).listen(PORT, () => console.log(`mock aliyun on :${PORT}`));
