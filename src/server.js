import * as http from 'node:http';
import * as fs from 'node:fs';
import { loadSettings } from './settings.js';
import { createRoom } from './room.js';
import { createBridge } from './bridge.js';

const assets = {
  '/': ['../web/index.html', 'text/html; charset=utf-8'],
  '/app.js': ['../web/app.js', 'text/javascript; charset=utf-8'],
  '/presentation.js': ['../web/presentation.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['../web/style.css', 'text/css; charset=utf-8'],
  '/manifest.webmanifest': ['../web/manifest.webmanifest', 'application/manifest+json; charset=utf-8'],
  '/icon.svg': ['../web/icon.svg', 'image/svg+xml; charset=utf-8'],
};

function send(res, status, value, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "default-src 'self'; connect-src 'self'; style-src 'self'; script-src 'self'; base-uri 'none'; form-action 'none'" });
  res.end(type.startsWith('application/json') ? JSON.stringify(value) : value);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let bytes = 0, body = '';
    req.on('data', chunk => {
      bytes += chunk.length;
      if (bytes > 16384) { reject(Object.assign(new Error('Body exceeds 16 KB.'), { status: 413 })); req.resume(); return; }
      body += chunk;
    });
    req.on('end', () => {
      try { resolve(JSON.parse(body)); } catch { reject(Object.assign(new Error('Invalid JSON.'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}

export function createChatServer({ settings, room, bridge, fileSystem = fs } = {}) {
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (req.method === 'GET' && url.pathname === '/health') return send(res, 200, { ok: true });
      const login = req.headers['tailscale-user-login'];
      if (typeof login !== 'string' || !settings.allowedUsers.includes(login)) return send(res, 403, { error: 'Forbidden.' });
      const author = typeof req.headers['tailscale-user-name'] === 'string' && req.headers['tailscale-user-name'].trim() || login;
      if (req.method === 'POST') {
        if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) return send(res, 415, { error: 'Content-Type must be application/json.' });
        if (req.headers.origin) {
          let origin;
          try { origin = new URL(req.headers.origin); } catch { return send(res, 403, { error: 'Invalid Origin.' }); }
          if (origin.host !== req.headers.host) return send(res, 403, { error: 'Origin does not match Host.' });
        }
      }
      if (req.method === 'GET' && assets[url.pathname]) {
        const [file, type] = assets[url.pathname];
        return send(res, 200, fileSystem.readFileSync(new URL(file, import.meta.url), 'utf8'), type);
      }
      if (req.method === 'GET' && url.pathname === '/api/me') return send(res, 200, { login, name: author });
      if (req.method === 'GET' && url.pathname === '/api/members') return send(res, 200, bridge.members());
      if (req.method === 'GET' && url.pathname === '/api/threads') return send(res, 200, bridge.threads());
      if (req.method === 'GET' && url.pathname === '/api/messages') {
        const after = Number(url.searchParams.get('after') || 0);
        const limit = Number(url.searchParams.get('limit') || 100);
        if (!Number.isSafeInteger(after) || after < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 2000) return send(res, 400, { error: 'Invalid cursor or limit.' });
        const thread = url.searchParams.get('thread');
        if (!thread || !bridge.threads().some(item => item.id === thread)) return send(res, 400, { error: 'Invalid thread.' });
        return send(res, 200, room.after(after, limit, thread, bridge.mainId()).map(message => ({ ...message, thread: message.thread || bridge.mainId() })));
      }
      if (req.method === 'GET' && url.pathname === '/api/stream') {
        const after = Number(url.searchParams.get('after') || 0);
        if (!Number.isSafeInteger(after) || after < 0) return send(res, 400, { error: 'Invalid cursor.' });
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
        let last = after;
        const write = message => { if (message.id > last || message.key) { last = Math.max(last, message.id); res.write(`data: ${JSON.stringify({ ...message, thread: message.thread || bridge.mainId() })}\n\n`); } };
        const unsubscribe = room.subscribe(write);
        const unpresence = bridge.onPresence(value => res.write(`event: presence\ndata: ${JSON.stringify(value)}\n\n`));
        const unthreads = bridge.onThreads(value => res.write(`event: threads\ndata: ${JSON.stringify(value)}\n\n`));
        for (const message of room.after(after, 2000)) write(message);
        for (const message of room.all().filter(item => item.key && item.id <= after)) write(message);
        res.write(`event: presence\ndata: ${JSON.stringify(bridge.presence())}\n\n`);
        res.write(`event: threads\ndata: ${JSON.stringify(bridge.threads())}\n\n`);
        const timer = setInterval(() => res.write(': keepalive\n\n'), 25000);
        res.on('close', () => { clearInterval(timer); unsubscribe(); unpresence(); unthreads(); });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/messages') {
        const body = await readJson(req);
        if (!body || typeof body !== 'object' || Array.isArray(body) || typeof body.text !== 'string' || !body.text.trim() || body.text.length > 4000)
          return send(res, 400, { error: 'Text must be 1 to 4000 characters.' });
        if (body.reply_to !== undefined && (!Number.isSafeInteger(body.reply_to) || body.reply_to < 1)) return send(res, 400, { error: 'Invalid reply_to.' });
        if (typeof body.thread !== 'string') return send(res, 400, { error: 'Thread is required.' });
        const message = await bridge.postHuman(author, body.text, body.thread, body.reply_to);
        return send(res, 201, message);
      }
      if (req.method === 'POST' && url.pathname === '/api/teams') {
        const body = await readJson(req);
        if (!body || typeof body.name !== 'string' || !/^[\p{L}\p{N} _-]{1,40}$/u.test(body.name) || !body.name.trim()) return send(res, 400, { error: 'Name must be 1 to 40 letters, digits, spaces, - or _.' });
        if (body.goal !== undefined && (typeof body.goal !== 'string' || body.goal.length > 1000)) return send(res, 400, { error: 'Goal must be at most 1000 characters.' });
        return send(res, 201, await bridge.addTeam(body.name.trim(), body.goal?.trim() || ''));
      }
      const teamAction = /^\/api\/teams\/([^/]+)\/(pause|resume)$/.exec(url.pathname);
      if (req.method === 'POST' && teamAction) {
        const body = await readJson(req);
        if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length) return send(res, 400, { error: 'Expected an empty JSON object.' });
        let id;
        try { id = decodeURIComponent(teamAction[1]); } catch { return send(res, 400, { error: 'Invalid team ID.' }); }
        if (!id || id.includes('/')) return send(res, 400, { error: 'Invalid team ID.' });
        return send(res, 200, await bridge[teamAction[2] === 'pause' ? 'pauseTeam' : 'resumeTeam'](id, author));
      }
      const proposalAction = /^\/api\/teams\/([^/]+)\/proposals\/([1-9]\d*)\/(approve|reject)$/.exec(url.pathname);
      if (req.method === 'POST' && proposalAction) {
        const body = await readJson(req);
        if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length) return send(res, 400, { error: 'Expected an empty JSON object.' });
        let id;
        try { id = decodeURIComponent(proposalAction[1]); } catch { return send(res, 400, { error: 'Invalid team ID.' }); }
        if (!id || id.includes('/')) return send(res, 400, { error: 'Invalid team ID.' });
        return send(res, 200, await bridge.decideProposal(id, Number(proposalAction[2]), proposalAction[3]));
      }
      return send(res, 404, { error: 'Not found.' });
    } catch (error) { send(res, error.status || (error.message === 'Reply target not found.' ? 400 : 500), { error: error.message }); }
  });
}

export async function main() {
  const settings = loadSettings();
  const room = createRoom(settings.roomPath);
  const bridge = createBridge({ settings, room });
  await bridge.start();
  const server = createChatServer({ settings, room, bridge });
  server.listen(settings.port, '127.0.0.1', () => console.log(`Chat listening on 127.0.0.1:${settings.port}`));
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { bridge.stop(); server.close(); });
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch(error => { console.error(error); process.exitCode = 1; });
