import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { createChatServer } from '../src/server.js';
import { createRoom } from '../src/room.js';
import { createBridge } from '../src/bridge.js';
import { loadSettings } from '../src/settings.js';

const dot = { id: 'dot1', name: 'Nova', home_duty_id: 'home1' };
class Emitter {
  listeners = new Map();
  on(name, callback) { this.listeners.set(name, [...(this.listeners.get(name) || []), callback]); return this; }
  emit(name, ...args) { for (const callback of this.listeners.get(name) || []) callback(...args); }
}
class Response extends Emitter {
  status = 0;
  chunks = [];
  writeHead(status, headers) { this.status = status; this.headers = headers; }
  write(chunk) { this.chunks.push(chunk); }
  end(chunk) { if (chunk) this.chunks.push(chunk); this.resolve?.(this); }
  get text() { return this.chunks.join(''); }
  get json() { return JSON.parse(this.text); }
}
function request(server, { url = '/', method = 'GET', headers = {}, body } = {}) {
  const req = new Emitter();
  req.url = url; req.method = method; req.headers = { host: 'localhost:8790', ...headers };
  const res = new Response();
  const done = new Promise(resolve => { res.resolve = resolve; });
  server.emit('request', req, res);
  if (body !== undefined) queueMicrotask(() => { req.emit('data', Buffer.from(body)); req.emit('end'); });
  return { req, res, done };
}
async function fixture() {
  const cwd = fs.mkdtempSync('/tmp/crewboss-chat-http-');
  const settings = { cwd, bin: 'fake-crewboss', allowedUsers: ['guest'], statePath: `${cwd}/.crewboss/chat/state.json`, roomPath: `${cwd}/.crewboss/chat/room.jsonl` };
  const room = createRoom(settings.roomPath);
  const calls = [];
  const cli = async args => {
    calls.push(args);
    if (args[0] === 'dot' && args[1] === 'list') return JSON.stringify([dot]);
    if (args[0] === 'personas') return '[]';
    return '';
  };
  const bridge = createBridge({ settings, room, cli, detached: () => {} });
  await bridge.refresh();
  const server = createChatServer({ settings, room, bridge });
  return { server, room, bridge, calls };
}
const auth = { 'tailscale-user-login': 'guest', 'tailscale-user-name': 'Guest' };

test('server returns 403 without login and for a login not allowed', async () => {
  const { server } = await fixture();
  assert.equal((await request(server, { url: '/api/me' }).done).status, 403);
  assert.equal((await request(server, { headers: { 'tailscale-user-login': 'other' } }).done).status, 403);
  assert.equal((await request(server, { url: '/health' }).done).status, 200);
});

test('server rejects wrong content type and cross-origin POST', async () => {
  const { server } = await fixture();
  assert.equal((await request(server, { url: '/api/messages', method: 'POST', headers: auth, body: '{}' }).done).status, 415);
  assert.equal((await request(server, { url: '/api/messages', method: 'POST', headers: { ...auth, 'content-type': 'application/json', origin: 'https://different-host' }, body: '{}' }).done).status, 403);
});

test('server POST stores a human message and routes it to the dot', async () => {
  const { server, room, calls } = await fixture();
  const response = await request(server, { url: '/api/messages', method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ text: 'Hello' }) }).done;
  assert.equal(response.status, 201);
  assert.equal(room.get(1).author, 'Guest');
  assert.deepEqual(calls.at(-1), ['dot', 'say', 'Nova', 'Hello', '--author', 'Guest']);
});

test('server GET after returns only newer messages', async () => {
  const { server, room } = await fixture();
  room.append({ author: 'Guest', author_kind: 'human', text: 'first' });
  room.append({ author: 'Guest', author_kind: 'human', text: 'second' });
  const response = await request(server, { url: '/api/messages?after=1&limit=5', headers: auth }).done;
  assert.deepEqual(response.json.map(item => item.text), ['second']);
});

test('server SSE sends newly appended room messages', async () => {
  const { server, room } = await fixture();
  const stream = request(server, { url: '/api/stream?after=0', headers: auth });
  assert.equal(stream.res.status, 200);
  room.append({ author: 'Nova', author_kind: 'dot', text: 'hello' });
  assert.match(stream.res.text, /"text":"hello"/);
  stream.res.emit('close');
});

test('settings refuse startup without CHAT_ALLOWED_USERS', () => {
  const cwd = fs.mkdtempSync('/tmp/crewboss-chat-settings-');
  assert.throws(() => loadSettings({ cwd, env: {} }), /CHAT_ALLOWED_USERS is required/);
});

test('settings use workspace env with process env precedence', () => {
  const cwd = fs.mkdtempSync('/tmp/crewboss-chat-settings-');
  fs.writeFileSync(`${cwd}/.env`, 'CHAT_ALLOWED_USERS=first\nCHAT_PORT=9000\nCREWBOSS_DOT=Nova\n');
  const value = loadSettings({ cwd, env: { CHAT_ALLOWED_USERS: 'second', CREWBOSS_CONFIG: '/tmp/config.json' } });
  assert.deepEqual(value.allowedUsers, ['second']);
  assert.equal(value.port, 9000);
  assert.equal(value.dot, 'Nova');
  assert.equal(value.config, '/tmp/config.json');
});
