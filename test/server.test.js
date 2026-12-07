import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createChatServer } from '../src/server.js';
import { createRoom } from '../src/room.js';
import { createBridge } from '../src/bridge.js';
import { loadSettings } from '../src/settings.js';

const team = { id: 'team1', name: 'Nova', status: 'Working', status_at: '2026-01-01T00:00:00Z' };
const scout = { id: 'team2', name: 'Scout', status: null, status_at: null, paused_at: null };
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
async function fixture({ teams = [team], existingRoom, teamViews = {}, todayRuns = [] } = {}) {
  const cwd = fs.mkdtempSync('/tmp/crewboss-chat-http-');
  const settings = { cwd, bin: 'fake-crewboss', allowedUsers: ['guest'], statePath: `${cwd}/.crewboss/chat/state.json`, roomPath: `${cwd}/.crewboss/chat/room.jsonl` };
  if (existingRoom) { fs.mkdirSync(`${cwd}/.crewboss/chat`, { recursive: true }); fs.writeFileSync(settings.roomPath, existingRoom); }
  const room = createRoom(settings.roomPath);
  const calls = [];
  const cli = async args => {
    calls.push(args);
    if (args[0] === 'team' && args[1] === 'list') return JSON.stringify(teams);
    if (args[0] === 'team' && args[1] === 'add') { const added = { id: 'team3', name: args[2] }; teams.push(added); return JSON.stringify(added); }
    if (args[0] === 'team' && ['pause', 'resume'].includes(args[1])) {
      const current = teams.find(item => item.id === args[2]);
      current.paused_at = args[1] === 'pause' ? '2026-12-06T12:00:00Z' : null;
      return JSON.stringify(current);
    }
    if (args[0] === 'team' && args[1] === 'say') return JSON.stringify({ id: 9000 });
    if (args[0] === 'team' && args[1] === 'show') return JSON.stringify({ ...teams.find(item => item.id === args[2]), members: [], tasks: [], watches: [], messages: [], proposals: [], ...teamViews[args[2]] });
    if (args[0] === 'proposal') {
      for (const view of Object.values(teamViews)) view.proposals = (view.proposals || []).filter(item => item.id !== Number(args[2]));
      return JSON.stringify({ id: Number(args[2]), status: args[1] === 'approve' ? 'approved' : 'rejected' });
    }
    if (args[0] === 'task' && args[1] === 'runs') return JSON.stringify(todayRuns);
    if (args[0] === 'runs' && args[1] === 'list') return '[]';
    if (args[0] === 'personas') return '[]';
    return '';
  };
  const bridge = createBridge({ settings, room, cli, detached: () => {} });
  await bridge.refresh();
  const server = createChatServer({ settings, room, bridge });
  return { server, room, bridge, calls };
}
const auth = { 'tailscale-user-login': 'guest', 'tailscale-user-name': 'Guest' };

test('every local web module import and script tag is served by the static asset map', () => {
  const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
  const serverSource = fs.readFileSync(path.join(root, 'src/server.js'), 'utf8');
  const assetBlock = serverSource.match(/const assets = \{([\s\S]*?)\n\};/);
  assert.ok(assetBlock, 'server static asset map exists');
  const assetKeys = new Set([...assetBlock[1].matchAll(/^\s*'([^']+)'\s*:/gm)].map(match => match[1]));
  const webFiles = fs.readdirSync(path.join(root, 'web')).filter(file => file.endsWith('.js'));
  const references = [];
  for (const file of webFiles) {
    const source = fs.readFileSync(path.join(root, 'web', file), 'utf8');
    for (const match of source.matchAll(/\bimport\s+(?:[^'";]*?\s+from\s*)?['"](\.\/[^'"]+\.js)['"]/g)) {
      references.push(`${file}: ${match[1]}`);
      assert.ok(assetKeys.has(`/${path.basename(match[1])}`), `${file} import ${match[1]} is present in the static asset map`);
    }
  }
  const html = fs.readFileSync(path.join(root, 'web/index.html'), 'utf8');
  for (const match of html.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi)) {
    const src = match[1];
    if (src.startsWith('./') && src.endsWith('.js')) {
      references.push(`index.html: ${src}`);
      assert.ok(assetKeys.has(`/${path.basename(src)}`), `index.html script ${src} is present in the static asset map`);
    } else if (src.startsWith('/') && src.endsWith('.js')) {
      references.push(`index.html: ${src}`);
      assert.ok(assetKeys.has(src), `index.html script ${src} is present in the static asset map`);
    }
  }
  assert.ok(references.length, 'web references at least one local JavaScript module');
});

test('GET /presentation.js returns JavaScript', async () => {
  const { server } = await fixture();
  const response = await request(server, { url: '/presentation.js', headers: auth }).done;
  assert.equal(response.status, 200);
  assert.match(response.headers['Content-Type'], /^text\/javascript;\s*charset=utf-8$/i);
});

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

test('server POST stores a human message and routes it to the team', async () => {
  const { server, room, calls } = await fixture();
  const response = await request(server, { url: '/api/messages', method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ thread: 'team:team1', text: 'Hello' }) }).done;
  assert.equal(response.status, 201);
  assert.equal(room.get(1).author, 'Guest');
  assert.deepEqual(calls.at(-1), ['team', 'say', 'Nova', 'Hello', '--author', 'Guest', '--json']);
});

test('server GET after returns only newer messages', async () => {
  const { server, room } = await fixture();
  room.append({ thread: 'team:team1', author: 'Guest', author_kind: 'human', text: 'first' });
  room.append({ thread: 'team:team1', author: 'Guest', author_kind: 'human', text: 'second' });
  const response = await request(server, { url: '/api/messages?thread=team%3Ateam1&after=1&limit=5', headers: auth }).done;
  assert.deepEqual(response.json.map(item => item.text), ['second']);
});

test('server SSE sends newly appended room messages', async () => {
  const { server, room } = await fixture();
  const stream = request(server, { url: '/api/stream?after=0', headers: auth });
  assert.equal(stream.res.status, 200);
  room.append({ thread: 'team:team1', author: 'Nova', author_kind: 'team', text: 'hello' });
  assert.match(stream.res.text, /"text":"hello"/);
  stream.res.emit('close');
});

test('settings refuse startup without CHAT_ALLOWED_USERS', () => {
  const cwd = fs.mkdtempSync('/tmp/crewboss-chat-settings-');
  assert.throws(() => loadSettings({ cwd, env: {} }), /CHAT_ALLOWED_USERS is required/);
});

test('settings use workspace env with process env precedence', () => {
  const cwd = fs.mkdtempSync('/tmp/crewboss-chat-settings-');
  fs.writeFileSync(`${cwd}/.env`, 'CHAT_ALLOWED_USERS=first\nCHAT_PORT=9000\nCREWBOSS_TEAM=Nova\n');
  const value = loadSettings({ cwd, env: { CHAT_ALLOWED_USERS: 'second', CREWBOSS_CONFIG: '/tmp/config.json' } });
  assert.deepEqual(value.allowedUsers, ['second']);
  assert.equal(value.port, 9000);
  assert.equal(value.team, 'Nova');
  assert.equal(value.config, '/tmp/config.json');
});

test('GET threads lists General first and includes status, last message, and activity fields', async () => {
  const { server, room, bridge } = await fixture({ teams: [team, scout] });
  room.append({ thread: 'team:team2', at: '2026-12-04T11:00:00Z', author: 'Scout', author_kind: 'team', text: 'x'.repeat(130) });
  const response = await request(server, { url: '/api/threads', headers: auth }).done;
  assert.equal(response.status, 200);
  assert.deepEqual(response.json.map(item => item.id), ['team:team1', 'team:team2']);
  assert.equal(response.json[0].title, 'General');
  assert.equal(response.json[0].subtitle, 'Nova');
  assert.equal(response.json[0].status, 'Working');
  assert.equal(response.json[0].paused, false);
  assert.equal(response.json[0].paused_at, null);
  assert.deepEqual(Object.keys(response.json[0]).sort(), ['header','id','kind','last_message','main','paused','paused_at','rounds_running','status','status_at','subtitle','thinking','title','working_runs'].sort());
  assert.equal(response.json[1].last_message.text.length, 120);
  assert.equal(bridge.threads()[1].main, false);
});

test('team thread header includes goal, metric trend, lead success summary, questions, and role proposals', async () => {
  const ended = new Date().toISOString();
  const { server, calls } = await fixture({ teamViews: { team1: {
    goal: 'Improve reliability', members: [{ id: 'm1', name: 'Alex', role: 'ops', lead: true }],
    watches: [{ name: 'Uptime', metric: true, last_output: '99.9%', previous_output: '99.8%' }],
    tasks: [{ title: 'Review alerts', awaiting_reply: true, waiting_question: { text: 'Which threshold?' } }],
    messages: [{ id: 8, direction: 'out', kind: 'question', text: 'Ship today?' }],
    proposals: [{ id: 7, member_id: 'm1', member_name: 'Alex', text: 'Updated role' }],
  } }, todayRuns: [{ id: 50, kind: 'member', member: { id: 'm1', name: 'Alex' }, team: { id: 'team1' }, ended_at: ended, summary: 'Reviewed alerts', status: 'ok', task: null }] });
  const response = await request(server, { url: '/api/threads', headers: auth }).done;
  const header = response.json[0].header;
  assert.equal(header.goal, 'Improve reliability');
  assert.deepEqual(header.metric, { name: 'Uptime', latest: '99.9%', previous: '99.8%' });
  assert.deepEqual(header.members[0].today, []);
  assert.deepEqual(header.members[0].last_successful, { summary: 'Reviewed alerts', status: 'ok' });
  assert.deepEqual(header.questions.map(item => item.text), ['Ship today?', 'Which threshold?']);
  assert.deepEqual(header.proposals.map(item => item.id), [7]);
  assert.ok(calls.some(args => args[0] === 'team' && args[1] === 'show'));
  assert.ok(calls.some(args => args[0] === 'task' && args[1] === 'runs' && args.includes('--changed-since')));
});

test('proposal approve and reject require team ownership and refresh pending proposals', async () => {
  const proposals = [{ id: 7, member_id: 'm1', text: 'Improve role' }, { id: 8, member_id: 'm1', text: 'Another role' }];
  const { server, calls } = await fixture({ teamViews: { team1: { proposals } } });
  const headers = { ...auth, 'content-type': 'application/json' };
  const post = (id, action, teamId = 'team1') => request(server, {
    url: `/api/teams/${teamId}/proposals/${id}/${action}`, method: 'POST', headers, body: '{}',
  }).done;
  assert.equal((await post(7, 'approve', 'missing')).status, 404);
  assert.equal((await post(99, 'approve')).status, 404);
  const approved = await post(7, 'approve');
  assert.equal(approved.status, 200);
  assert.deepEqual(approved.json.header.proposals.map(item => item.id), [8]);
  const rejected = await post(8, 'reject');
  assert.equal(rejected.status, 200);
  assert.deepEqual(rejected.json.header.proposals, []);
  assert.deepEqual(calls.filter(args => args[0] === 'proposal'), [
    ['proposal', 'approve', '7', '--json'], ['proposal', 'reject', '8', '--json'],
  ]);
});

test('GET messages filters by thread and reads old room lines as General', async () => {
  const old = JSON.stringify({ id: 1, at: '2026-12-04T10:00:00Z', author: 'Old', text: 'legacy' }) + '\n';
  const { server, room } = await fixture({ teams: [team, scout], existingRoom: old });
  room.append({ thread: 'team:team2', author: 'Scout', text: 'scout' });
  const general = await request(server, { url: '/api/messages?thread=team%3Ateam1', headers: auth }).done;
  const other = await request(server, { url: '/api/messages?thread=team%3Ateam2', headers: auth }).done;
  assert.deepEqual(general.json.map(item => item.text), ['legacy']);
  assert.equal(general.json[0].thread, 'team:team1');
  assert.deepEqual(other.json.map(item => item.text), ['scout']);
  assert.equal((await request(server, { url: '/api/messages', headers: auth }).done).status, 400);
});

test('POST teams validates name and calls team add with JSON', async () => {
  const { server, calls } = await fixture();
  const headers = { ...auth, 'content-type': 'application/json' };
  for (const name of ['', 'bad!', 'x'.repeat(41)]) {
    const response = await request(server, { url: '/api/teams', method: 'POST', headers, body: JSON.stringify({ name }) }).done;
    assert.equal(response.status, 400);
  }
  const response = await request(server, { url: '/api/teams', method: 'POST', headers, body: JSON.stringify({ name: 'New Team', goal: 'Improve quality' }) }).done;
  assert.equal(response.status, 201);
  assert.equal(response.json.id, 'team:team3');
  assert.deepEqual(calls.find(args => args[0] === 'team' && args[1] === 'add'), ['team', 'add', 'New Team', '--goal', 'Improve quality', '--json']);
});

test('POST team pause and resume update thread status and append system messages', async () => {
  const { server, room, calls } = await fixture({ teams: [{ ...team, status: 'Working', paused_at: null }] });
  const headers = { ...auth, 'content-type': 'application/json' };
  const post = action => request(server, { url: `/api/teams/team1/${action}`, method: 'POST', headers, body: '{}' }).done;
  const paused = await post('pause');
  assert.equal(paused.status, 200);
  assert.equal(paused.json.status, 'Working');
  assert.equal(paused.json.paused, true);
  assert.equal(paused.json.paused_at, '2026-12-06T12:00:00Z');
  const listedPaused = (await request(server, { url: '/api/threads', headers: auth }).done).json[0];
  assert.equal(listedPaused.status, 'Working');
  assert.equal(listedPaused.paused, true);
  assert.equal(room.get(1).text, 'Nova paused by Guest');
  const sent = await request(server, { url: '/api/messages', method: 'POST', headers, body: JSON.stringify({ thread: 'team:team1', text: 'Read later' }) }).done;
  assert.equal(sent.status, 201);
  assert.deepEqual(calls.at(-1), ['team', 'say', 'Nova', 'Read later', '--author', 'Guest', '--json']);
  const resumed = await post('resume');
  assert.equal(resumed.status, 200);
  assert.equal(resumed.json.status, 'Working');
  assert.equal(resumed.json.paused, false);
  assert.equal(resumed.json.paused_at, null);
  assert.equal(room.get(room.latest()).text, 'Nova resumed by Guest');
  assert.deepEqual(calls.filter(args => args[0] === 'team' && ['pause', 'resume'].includes(args[1])), [
    ['team', 'pause', 'team1', '--json'], ['team', 'resume', 'team1', '--json'],
  ]);
});

test('POST team actions reject unknown IDs and invalid requests', async () => {
  const { server, room, calls } = await fixture({ teams: [{ ...team, status: 'Working', paused_at: null }] });
  const headers = { ...auth, 'content-type': 'application/json' };
  for (const action of ['pause', 'resume']) {
    const unknown = await request(server, { url: `/api/teams/missing/${action}`, method: 'POST', headers, body: '{}' }).done;
    assert.equal(unknown.status, 404);
    assert.equal((await request(server, { url: `/api/teams/team1/${action}`, method: 'POST', body: '{}' }).done).status, 403);
    assert.equal((await request(server, { url: `/api/teams/team1/${action}`, method: 'POST', headers: auth, body: '{}' }).done).status, 415);
    assert.equal((await request(server, { url: `/api/teams/team1/${action}`, method: 'POST', headers: { ...headers, origin: 'https://other.invalid' }, body: '{}' }).done).status, 403);
    assert.equal((await request(server, { url: `/api/teams/team1/${action}`, method: 'POST', headers, body: '{"unexpected":true}' }).done).status, 400);
  }
  assert.equal(calls.some(args => ['pause', 'resume'].includes(args[1])), false);
  assert.equal(room.latest(), 0);
});

test('SSE sends thread updates and every new message with its thread', async () => {
  const { server, room } = await fixture();
  const stream = request(server, { url: '/api/stream', headers: auth });
  room.append({ thread: 'team:team1', author: 'Nova', text: 'hello' });
  assert.match(stream.res.text, /event: threads/);
  assert.match(stream.res.text, /"thread":"team:team1"/);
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

test('SSE threads event updates when a team status changes', async () => {
  const changing = { ...team };
  const { server, bridge } = await fixture({ teams: [changing] });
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
  const skipped = room.append({ key: 'round:1', thread: 'team:team1', author: 'Nova round', author_kind: 'round', text: '',
    round: { id: 1, status: 'skipped', summary: '', actions: [] } });
  const first = room.append({ key: 'round:2', thread: 'team:team1', author: 'Improve traffic', author_kind: 'round', text: '',
    round: { id: 2, status: 'running', summary: '', actions: [] } });
  const updated = room.append({ key: 'round:2', thread: 'team:team1', author: 'Improve traffic', author_kind: 'round', text: 'Done',
    round: { id: 2, status: 'ok', summary: 'Done', actions: ['Published report'] } });
  room.append({ key: 'round:3', thread: 'team:team1', author: 'Nova round', author_kind: 'round', text: '',
    round: { id: 3, status: 'skipped', summary: '', actions: [] } });
  const response = await request(server, { url: '/api/messages?thread=team%3Ateam1', headers: auth }).done;
  assert.equal(response.json.length, 3);
  assert.equal(response.json[0].id, skipped.id);
  assert.equal(response.json[0].round.status, 'skipped');
  assert.equal(response.json[1].id, first.id);
  assert.equal(response.json[1].round.status, 'ok');
  assert.equal((await request(server, { url: '/api/threads', headers: auth }).done).json[0].last_message, null);
  assert.equal(updated.id, first.id);
  assert.equal((stream.res.text.match(/"key":"round:2"/g) || []).length, 2);
  stream.res.emit('close');
});
