import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { createChatServer } from '../src/server.js';
import { createRoom } from '../src/room.js';
import { createBridge } from '../src/bridge.js';
import { loadSettings } from '../src/settings.js';

const dot = { id: 'dot1', name: 'Nova', home_duty_id: 'home1', status: 'Working', status_at: '2026-01-01T00:00:00Z' };
const scout = { id: 'dot2', name: 'Scout', home_duty_id: 'home2', status: null, status_at: null, paused_at: null };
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
async function fixture({ dots = [dot], existingRoom } = {}) {
  const cwd = fs.mkdtempSync('/tmp/crewboss-chat-http-');
  const settings = { cwd, bin: 'fake-crewboss', allowedUsers: ['guest'], statePath: `${cwd}/.crewboss/chat/state.json`, roomPath: `${cwd}/.crewboss/chat/room.jsonl` };
  if (existingRoom) { fs.mkdirSync(`${cwd}/.crewboss/chat`, { recursive: true }); fs.writeFileSync(settings.roomPath, existingRoom); }
  const room = createRoom(settings.roomPath);
  const calls = [];
  const cli = async args => {
    calls.push(args);
    if (args[0] === 'dot' && args[1] === 'list') return JSON.stringify(dots);
    if (args[0] === 'dot' && args[1] === 'add') { const added = { id: 'dot3', name: args[2], home_duty_id: 'home3' }; dots.push(added); return JSON.stringify(added); }
    if (args[0] === 'dot' && ['pause', 'resume'].includes(args[1])) {
      const current = dots.find(item => item.id === args[2]);
      current.paused_at = args[1] === 'pause' ? '2026-12-06T12:00:00Z' : null;
      return JSON.stringify(current);
    }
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
  const response = await request(server, { url: '/api/messages', method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ thread: 'dot:dot1', text: 'Hello' }) }).done;
  assert.equal(response.status, 201);
  assert.equal(room.get(1).author, 'Guest');
  assert.deepEqual(calls.at(-1), ['dot', 'say', 'Nova', 'Hello', '--author', 'Guest', '--json']);
});

test('server GET after returns only newer messages', async () => {
  const { server, room } = await fixture();
  room.append({ thread: 'dot:dot1', author: 'Guest', author_kind: 'human', text: 'first' });
  room.append({ thread: 'dot:dot1', author: 'Guest', author_kind: 'human', text: 'second' });
  const response = await request(server, { url: '/api/messages?thread=dot%3Adot1&after=1&limit=5', headers: auth }).done;
  assert.deepEqual(response.json.map(item => item.text), ['second']);
});

test('server SSE sends newly appended room messages', async () => {
  const { server, room } = await fixture();
  const stream = request(server, { url: '/api/stream?after=0', headers: auth });
  assert.equal(stream.res.status, 200);
  room.append({ thread: 'dot:dot1', author: 'Nova', author_kind: 'dot', text: 'hello' });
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

test('GET threads lists General first and includes status, last message, and activity fields', async () => {
  const { server, room, bridge } = await fixture({ dots: [dot, scout] });
  room.append({ thread: 'dot:dot2', at: '2026-12-04T11:00:00Z', author: 'Scout', text: 'x'.repeat(130) });
  const response = await request(server, { url: '/api/threads', headers: auth }).done;
  assert.equal(response.status, 200);
  assert.deepEqual(response.json.map(item => item.id), ['dot:dot1', 'dot:dot2']);
  assert.equal(response.json[0].title, 'General');
  assert.equal(response.json[0].subtitle, 'Nova');
  assert.equal(response.json[0].status, 'Working');
  assert.equal(response.json[0].paused, false);
  assert.equal(response.json[0].paused_at, null);
  assert.deepEqual(Object.keys(response.json[0]).sort(), ['id','kind','last_message','main','paused','paused_at','rounds_running','status','status_at','subtitle','thinking','title','working_runs'].sort());
  assert.equal(response.json[1].last_message.text.length, 120);
  assert.equal(bridge.threads()[1].main, false);
});

test('GET messages filters by thread and reads old room lines as General', async () => {
  const old = JSON.stringify({ id: 1, at: '2026-12-04T10:00:00Z', author: 'Old', text: 'legacy' }) + '\n';
  const { server, room } = await fixture({ dots: [dot, scout], existingRoom: old });
  room.append({ thread: 'dot:dot2', author: 'Scout', text: 'scout' });
  const general = await request(server, { url: '/api/messages?thread=dot%3Adot1', headers: auth }).done;
  const other = await request(server, { url: '/api/messages?thread=dot%3Adot2', headers: auth }).done;
  assert.deepEqual(general.json.map(item => item.text), ['legacy']);
  assert.equal(general.json[0].thread, 'dot:dot1');
  assert.deepEqual(other.json.map(item => item.text), ['scout']);
  assert.equal((await request(server, { url: '/api/messages', headers: auth }).done).status, 400);
});

test('POST dots validates name and calls dot add with JSON', async () => {
  const { server, calls } = await fixture();
  const headers = { ...auth, 'content-type': 'application/json' };
  for (const name of ['', 'bad!', 'x'.repeat(41)]) {
    const response = await request(server, { url: '/api/dots', method: 'POST', headers, body: JSON.stringify({ name }) }).done;
    assert.equal(response.status, 400);
  }
  const response = await request(server, { url: '/api/dots', method: 'POST', headers, body: JSON.stringify({ name: 'New Dot' }) }).done;
  assert.equal(response.status, 201);
  assert.equal(response.json.id, 'dot:dot3');
  assert.deepEqual(calls.find(args => args[0] === 'dot' && args[1] === 'add'), ['dot', 'add', 'New Dot', '--json']);
});

test('POST dot pause and resume update thread status and append system messages', async () => {
  const { server, room, calls } = await fixture({ dots: [{ ...dot, status: 'Working', paused_at: null }] });
  const headers = { ...auth, 'content-type': 'application/json' };
  const post = action => request(server, { url: `/api/dots/dot1/${action}`, method: 'POST', headers, body: '{}' }).done;
  const paused = await post('pause');
  assert.equal(paused.status, 200);
  assert.equal(paused.json.status, 'Working');
  assert.equal(paused.json.paused, true);
  assert.equal(paused.json.paused_at, '2026-12-06T12:00:00Z');
  const listedPaused = (await request(server, { url: '/api/threads', headers: auth }).done).json[0];
  assert.equal(listedPaused.status, 'Working');
  assert.equal(listedPaused.paused, true);
  assert.equal(room.get(1).text, 'Nova paused by Guest');
  const sent = await request(server, { url: '/api/messages', method: 'POST', headers, body: JSON.stringify({ thread: 'dot:dot1', text: 'Read later' }) }).done;
  assert.equal(sent.status, 201);
  assert.deepEqual(calls.at(-1), ['dot', 'say', 'Nova', 'Read later', '--author', 'Guest', '--json']);
  const resumed = await post('resume');
  assert.equal(resumed.status, 200);
  assert.equal(resumed.json.status, 'Working');
  assert.equal(resumed.json.paused, false);
  assert.equal(resumed.json.paused_at, null);
  assert.equal(room.get(room.latest()).text, 'Nova resumed by Guest');
  assert.deepEqual(calls.filter(args => args[0] === 'dot' && ['pause', 'resume'].includes(args[1])), [
    ['dot', 'pause', 'dot1', '--json'], ['dot', 'resume', 'dot1', '--json'],
  ]);
});

test('POST dot actions reject unknown IDs and invalid requests', async () => {
  const { server, room, calls } = await fixture({ dots: [{ ...dot, status: 'Working', paused_at: null }] });
  const headers = { ...auth, 'content-type': 'application/json' };
  for (const action of ['pause', 'resume']) {
    const unknown = await request(server, { url: `/api/dots/missing/${action}`, method: 'POST', headers, body: '{}' }).done;
    assert.equal(unknown.status, 404);
    assert.equal((await request(server, { url: `/api/dots/dot1/${action}`, method: 'POST', body: '{}' }).done).status, 403);
    assert.equal((await request(server, { url: `/api/dots/dot1/${action}`, method: 'POST', headers: auth, body: '{}' }).done).status, 415);
    assert.equal((await request(server, { url: `/api/dots/dot1/${action}`, method: 'POST', headers: { ...headers, origin: 'https://other.invalid' }, body: '{}' }).done).status, 403);
    assert.equal((await request(server, { url: `/api/dots/dot1/${action}`, method: 'POST', headers, body: '{"unexpected":true}' }).done).status, 400);
  }
  assert.equal(calls.some(args => ['pause', 'resume'].includes(args[1])), false);
  assert.equal(room.latest(), 0);
});

test('SSE sends thread updates and every new message with its thread', async () => {
  const { server, room } = await fixture();
  const stream = request(server, { url: '/api/stream', headers: auth });
  room.append({ thread: 'dot:dot1', author: 'Nova', text: 'hello' });
  assert.match(stream.res.text, /event: threads/);
  assert.match(stream.res.text, /"thread":"dot:dot1"/);
  stream.res.emit('close');
});

test('POST messages rejects plain session text but accepts a reply to its agent', async () => {
  const { server, bridge, room, calls } = await fixture();
  const thread = 'session:uds:/tmp/session.sock';
  await bridge.handleEvent({ id: 1, run_id: 50, direction: 'out', kind: 'question', notify: 'uds:/tmp/session.sock', run_name: 'dev', at: new Date().toISOString(), message: 'Which option?' });
  const headers = { ...auth, 'content-type': 'application/json' };
  const post = body => request(server, { url: '/api/messages', method: 'POST', headers, body: JSON.stringify(body) }).done;
  assert.equal((await post({ thread, text: 'plain' })).status, 400);
  assert.equal(room.latest(), 1);
  assert.equal((await post({ thread, text: 'Use A', reply_to: 1 })).status, 201);
  assert.deepEqual(calls.at(-1), ['say', '50', 'Use A']);
});

test('SSE threads event updates when a dot status changes', async () => {
  const changing = { ...dot };
  const { server, bridge } = await fixture({ dots: [changing] });
  const stream = request(server, { url: '/api/stream', headers: auth });
  changing.status = 'Ready for review';
  changing.paused_at = '2026-12-06T12:00:00Z';
  changing.status_at = new Date().toISOString();
  await bridge.refresh();
  assert.match(stream.res.text, /"status":"Ready for review"/);
  stream.res.emit('close');
});

test('skipped rounds stay in the messages API and a round update streams with the same id', async () => {
  const { server, room } = await fixture();
  const stream = request(server, { url: '/api/stream?after=0', headers: auth });
  const skipped = room.append({ key: 'round:1', thread: 'dot:dot1', author: 'Nova round', author_kind: 'round', text: '',
    round: { id: 1, status: 'skipped', summary: '', actions: [] } });
  const first = room.append({ key: 'round:2', thread: 'dot:dot1', author: 'Improve traffic', author_kind: 'round', text: '',
    round: { id: 2, status: 'running', summary: '', actions: [] } });
  const updated = room.append({ key: 'round:2', thread: 'dot:dot1', author: 'Improve traffic', author_kind: 'round', text: 'Done',
    round: { id: 2, status: 'ok', summary: 'Done', actions: ['Published report'] } });
  room.append({ key: 'round:3', thread: 'dot:dot1', author: 'Nova round', author_kind: 'round', text: '',
    round: { id: 3, status: 'skipped', summary: '', actions: [] } });
  const response = await request(server, { url: '/api/messages?thread=dot%3Adot1', headers: auth }).done;
  assert.equal(response.json.length, 3);
  assert.equal(response.json[0].id, skipped.id);
  assert.equal(response.json[0].round.status, 'skipped');
  assert.equal(response.json[1].id, first.id);
  assert.equal(response.json[1].round.status, 'ok');
  assert.equal((await request(server, { url: '/api/threads', headers: auth }).done).json[0].last_message.id, first.id);
  assert.equal(updated.id, first.id);
  assert.equal((stream.res.text.match(/"key":"round:2"/g) || []).length, 2);
  stream.res.emit('close');
});
