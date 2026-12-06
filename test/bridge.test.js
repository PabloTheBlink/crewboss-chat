import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { createRoom } from '../src/room.js';
import { createBridge, finishedText } from '../src/bridge.js';
import { readState } from '../src/state.js';

const directory = () => fs.mkdtempSync('/tmp/crewboss-chat-test-');
const setup = (cli, extra = {}) => {
  const cwd = directory();
  const settings = { cwd, bin: 'fake-crewboss', statePath: `${cwd}/.crewboss/chat/state.json`, roomPath: `${cwd}/.crewboss/chat/room.jsonl` };
  const room = createRoom(settings.roomPath);
  const bridge = createBridge({ settings, room, cli, detached: () => {}, ...extra });
  return { cwd, settings, room, bridge };
};
const dot = { id: 'dot1', name: 'Nova', home_duty_id: 'home1' };

test('pause and resume use JSON CLI commands, refresh thread status, and record the author', async () => {
  const current = { ...dot, status: 'Working', paused_at: null };
  const calls = [], updates = [];
  const { bridge, room } = setup(async args => {
    calls.push(args);
    if (args[0] === 'dot' && args[1] === 'list') return JSON.stringify([current]);
    if (args[0] === 'personas') return '[]';
    if (args[0] === 'dot' && ['pause', 'resume'].includes(args[1])) {
      current.paused_at = args[1] === 'pause' ? '2026-12-06T12:00:00Z' : null;
      return JSON.stringify({ ...current });
    }
    return '{}';
  });
  bridge.onThreads(value => updates.push(value[0].paused));
  await bridge.refresh();
  assert.equal(bridge.threads()[0].status, 'Working');
  assert.equal(bridge.threads()[0].paused, false);
  await bridge.postHuman('Guest', 'Before pause', 'dot:dot1');
  assert.equal(bridge.threads()[0].thinking, true);
  const paused = await bridge.pauseDot('Nova', '  Guest\nName  ');
  assert.equal(paused.status, 'Working');
  assert.equal(paused.paused, true);
  assert.equal(paused.paused_at, '2026-12-06T12:00:00Z');
  assert.equal(bridge.threads()[0].status, 'Working');
  assert.equal(bridge.threads()[0].thinking, false);
  assert.deepEqual(calls.filter(args => args[0] === 'dot' && args[1] === 'pause'), [['dot', 'pause', 'dot1', '--json']]);
  assert.deepEqual(room.get(2), { id: 2, at: room.get(2).at, thread: 'dot:dot1', author: 'Chat', author_kind: 'system', text: 'Nova paused by Guest Name' });
  await bridge.postHuman('Guest', 'Read this later', 'dot:dot1');
  assert.deepEqual(calls.at(-1), ['dot', 'say', 'Nova', 'Read this later', '--author', 'Guest', '--json']);
  assert.equal(bridge.threads()[0].thinking, false);
  const resumed = await bridge.resumeDot('dot1', 'Guest');
  assert.equal(resumed.status, 'Working');
  assert.equal(resumed.paused, false);
  assert.equal(resumed.paused_at, null);
  assert.deepEqual(calls.filter(args => args[0] === 'dot' && args[1] === 'resume'), [['dot', 'resume', 'dot1', '--json']]);
  assert.equal(room.get(room.latest()).text, 'Nova resumed by Guest');
  assert.ok(updates.includes(true));
  assert.equal(updates.at(-1), false);
});

test('pause and resume reject an unknown dot without calling the CLI', async () => {
  const calls = [];
  const { bridge, room } = setup(async args => {
    calls.push(args);
    return args[0] === 'dot' ? JSON.stringify([{ ...dot, status: 'Working', paused_at: null }]) : '[]';
  });
  await bridge.refresh();
  await assert.rejects(bridge.pauseDot('missing', 'Guest'), { status: 404 });
  await assert.rejects(bridge.resumeDot('missing', 'Guest'), { status: 404 });
  assert.equal(calls.some(args => ['pause', 'resume'].includes(args[1])), false);
  assert.equal(room.latest(), 0);
});

test('dot polling initializes cursor without importing old history', async () => {
  const calls = [];
  const { bridge, room, settings } = setup(async args => {
    calls.push(args);
    if (args[0] === 'dot') return JSON.stringify([dot]);
    if (args[0] === 'personas') return '[]';
    return JSON.stringify([{ id: 66, direction: 'out', text: 'old' }]);
  });
  await bridge.pollDots();
  assert.equal(room.latest(), 0);
  assert.equal(readState(settings.statePath).dots.dot1, 66);
  assert.deepEqual(calls.at(-1), ['duty', 'messages', 'home1', '--limit', '1', '--json']);
});

test('empty dot history polls without --after 0 and imports the first message', async () => {
  const calls = [];
  let messageAvailable = false;
  const { bridge, room, settings } = setup(async args => {
    calls.push(args);
    if (args[0] === 'dot') return JSON.stringify([dot]);
    if (args[0] === 'personas') return '[]';
    return JSON.stringify(messageAvailable ? [{ id: 1, direction: 'out', text: 'first' }] : []);
  });
  await bridge.pollDots();
  assert.equal(readState(settings.statePath).dots.dot1, 0);
  messageAvailable = true;
  await bridge.pollDots();
  assert.equal(room.latest(), 1);
  assert.equal(room.get(1).text, 'first');
  assert.deepEqual(calls.at(-1), ['duty', 'messages', 'home1', '--limit', '100', '--json']);
  assert.equal(calls.some(args => args.includes('--after') && args[args.indexOf('--after') + 1] === '0'), false);
});

test('a failed dot is logged and does not stop another dot or bridge startup', async () => {
  const other = { id: 'dot2', name: 'Scout', home_duty_id: 'home2' };
  const logs = [];
  let startupPoll = false;
  const { bridge, room } = setup(async args => {
    if (args[0] === 'dot') return JSON.stringify([dot, other]);
    if (args[0] === 'personas') return '[]';
    if (args[2] === 'home1' && startupPoll) throw new Error('CLI unavailable');
    if (args[2] === 'home2' && startupPoll) return JSON.stringify([{ id: 1, direction: 'out', text: 'still works' }]);
    return '[]';
  }, { log: message => logs.push(message), spawn: () => {
    const stream = { on() {} };
    const child = { stdout: stream, stderr: stream,
      once: (event, callback) => { if (event === 'close') queueMicrotask(callback); return child; }, kill() {} };
    return child;
  } });
  await bridge.pollDots();
  startupPoll = true;
  await bridge.start();
  assert.equal(room.latest(), 1);
  assert.equal(room.get(1).text, 'still works');
  assert.deepEqual(logs, ['Chat dots: Nova: CLI unavailable']);
  bridge.stop();
});

test('dot polling appends both authored in and out messages to the dot thread', async () => {
  let poll = 0;
  const { bridge, room, settings } = setup(async args => {
    if (args[0] === 'dot') return JSON.stringify([dot]);
    if (args[0] === 'personas') return '[]';
    return JSON.stringify(++poll === 1 ? [{ id: 5 }] : [
      { id: 6, direction: 'in', author: 'Guest', text: 'from this room' },
      { id: 7, direction: 'out', kind: 'question', text: 'Proceed?', at: '2026-01-01T00:00:00Z' },
    ]);
  });
  await bridge.pollDots();
  await bridge.pollDots();
  assert.equal(room.latest(), 2);
  assert.equal(room.get(1).author, 'Guest');
  assert.equal(room.get(1).thread, 'dot:dot1');
  assert.equal(room.get(2).author, 'Nova');
  assert.equal(room.get(2).author_kind, 'dot');
  assert.equal(room.get(2).kind, 'question');
  assert.equal(readState(settings.statePath).dots.dot1, 7);
});

test('dot polling displays unauthored and authored in messages from other channels without routing', async () => {
  const calls = [];
  let poll = 0;
  const { bridge, room, settings } = setup(async args => {
    calls.push(args);
    if (args[0] === 'dot') return JSON.stringify([dot]);
    if (args[0] === 'personas') return '[]';
    return JSON.stringify(++poll === 1 ? [{ id: 5 }] : [
      { id: 6, direction: 'in', author: null, text: '@Nova external question', at: '2026-01-01T00:00:00Z' },
      { id: 7, direction: 'in', author: 'Guest', text: 'already sent from room' },
    ]);
  });
  await bridge.pollDots();
  await bridge.pollDots();
  assert.equal(room.latest(), 2);
  assert.deepEqual(room.get(1), {
    id: 1, at: '2026-01-01T00:00:00Z', thread: 'dot:dot1', author: 'User', author_kind: 'human',
    via: 'other', text: '@Nova external question', kind: undefined,
  });
  assert.equal(room.get(2).author, 'Guest');
  assert.equal(readState(settings.statePath).dots.dot1, 7);
  assert.deepEqual(calls.at(-1), ['duty', 'messages', 'home1', '--after', '5', '--limit', '100', '--json']);
  assert.equal(calls.filter(args => args[0] === 'dot' && args[1] === 'say').length, 0);
});

test('finished event includes and clips an answer file inside workspace', () => {
  const cwd = directory();
  const file = `${cwd}/answer.md`;
  fs.writeFileSync(file, 'x'.repeat(1600));
  const text = finishedText({ message: `ok, exit 0, answer: ${file}` }, cwd);
  assert.match(text, /^ok, exit 0/);
  assert.equal(text.split('\n\n')[1].length, 1501);
  assert.ok(text.endsWith('…'));
});

test('finished event ignores answer paths outside workspace', () => {
  const cwd = directory();
  const outside = directory();
  fs.writeFileSync(`${outside}/answer.md`, 'secret');
  assert.equal(finishedText({ message: `ok, answer: ${outside}/answer.md` }, cwd), `ok, answer: ${outside}/answer.md`);
  fs.symlinkSync(`${outside}/answer.md`, `${cwd}/linked.md`);
  assert.equal(finishedText({ message: `ok, answer: ${cwd}/linked.md` }, cwd), `ok, answer: ${cwd}/linked.md`);
});

test('events dedupe by id and skip note and reply', async () => {
  const { bridge, room, settings } = setup(async () => '[]');
  await bridge.handleEvent({ id: 10, run_id: 125, direction: 'out', kind: 'note', message: 'quiet' });
  await bridge.handleEvent({ id: 11, run_id: 125, direction: 'out', kind: 'reply', message: 'quiet' });
  await bridge.handleEvent({ id: 12, run_id: 125, direction: 'out', kind: 'question', run_name: 'dev', message: 'Need input?' });
  await bridge.handleEvent({ id: 12, run_id: 125, direction: 'out', kind: 'question', run_name: 'dev', message: 'Need input?' });
  assert.equal(room.latest(), 1);
  assert.equal(room.get(1).author, 'dev #125');
  assert.equal(readState(settings.statePath).eventId, 12);
});

test('room launch is matched to started event and tracks working presence', async () => {
  const launched = [];
  const { bridge, room } = setup(async args => {
    if (args[0] === 'dot') return JSON.stringify([dot]);
    if (args[0] === 'personas') return JSON.stringify([{ name: 'dev' }]);
    return '[]';
  }, { detached: args => launched.push(args), now: () => 1000 });
  await bridge.refresh();
  await bridge.postHuman('Guest', '@dev check', 'dot:dot1');
  assert.deepEqual(launched[0], ['agent', 'dev', 'check\n\n(Requested by Guest in chat.)']);
  await bridge.handleEvent({ id: 1, run_id: 125, direction: 'out', kind: 'started', run_name: 'dev', at: new Date(1000).toISOString(), message: `dev@workspace: ${launched[0][2]}` });
  assert.equal(bridge.state.runs['125'].requestedBy, 'Guest');
  assert.equal(bridge.state.runs['125'].thread, 'dot:dot1');
  assert.equal(bridge.presence().working[0].name, 'dev #125');
  await bridge.handleEvent({ id: 2, run_id: 125, direction: 'out', kind: 'finished', run_name: 'dev', message: 'ok' });
  assert.equal(bridge.presence().working.length, 0);
  assert.equal(room.get(room.latest()).kind, 'finished');
});

test('human authors are sanitized for room display and dot say', async () => {
  const calls = [];
  const { bridge, room } = setup(async args => {
    calls.push(args);
    if (args[0] === 'dot' && args[1] === 'list') return JSON.stringify([dot]);
    if (args[0] === 'personas') return '[]';
    return '';
  });
  await bridge.refresh();
  const author = `  Guest\n\t${'A'.repeat(90)}\u0000  `;
  const sanitized = `Guest ${'A'.repeat(74)}`;
  await bridge.postHuman(author, 'Hello', 'dot:dot1');
  await bridge.postHuman('\n\u0000\t', 'Again', 'dot:dot1');
  assert.equal(room.get(1).author, sanitized);
  assert.equal(room.get(2).author, 'User');
  assert.deepEqual(calls.filter(args => args[0] === 'dot' && args[1] === 'say'), [
    ['dot', 'say', 'Nova', 'Hello', '--author', sanitized, '--json'],
    ['dot', 'say', 'Nova', 'Again', '--author', 'User', '--json'],
  ]);
});

test('event follower restarts with backoff and resumes after last event id', async () => {
  class Emitter {
    listeners = new Map();
    on(name, callback) { this.listeners.set(name, [...(this.listeners.get(name) || []), callback]); return this; }
    once(name, callback) {
      const wrapper = (...args) => {
        this.listeners.set(name, (this.listeners.get(name) || []).filter(item => item !== wrapper));
        callback(...args);
      };
      return this.on(name, wrapper);
    }
    emit(name, ...args) { for (const callback of this.listeners.get(name) || []) callback(...args); }
  }
  const calls = [], children = [], delays = [];
  let secondReady;
  const second = new Promise(resolve => { secondReady = resolve; });
  const spawn = (bin, args) => {
    calls.push(args);
    const child = new Emitter();
    child.stdout = new Emitter(); child.stderr = new Emitter();
    child.kill = () => queueMicrotask(() => child.emit('close', 0));
    children.push(child);
    if (children.length === 2) secondReady();
    return child;
  };
  const { bridge, room } = setup(async () => '[]', { spawn, sleep: async ms => { delays.push(ms); } });
  const watching = bridge.watchEvents();
  children[0].stdout.emit('data', '{"id":7,"run_id":125,"direction":"out","kind":"question","run_name":"dev","message":"Need input?"}\n');
  children[0].emit('close', 0);
  await second;
  bridge.stop();
  await watching;
  assert.deepEqual(calls, [
    ['events', '--follow', '--all-sessions', '--json'],
    ['events', '--follow', '--all-sessions', '--json', '--since', '7'],
  ]);
  assert.deepEqual(delays, [1000]);
  assert.equal(room.latest(), 1);
});

const scout = { id: 'dot2', name: 'Scout', home_duty_id: 'home2' };

test('event with dot goes to that dot thread; uds notify goes to a session; unknown event goes to General', async () => {
  const { bridge, room } = setup(async args => args[0] === 'dot' ? JSON.stringify([dot, scout]) : '[]');
  await bridge.refresh();
  const at = new Date().toISOString();
  await bridge.handleEvent({ id: 1, run_id: 1, direction: 'out', kind: 'started', at, run_name: 'dev', dot: { id: scout.id, name: scout.name }, notify: 'duty:home2', message: 'start' });
  await bridge.handleEvent({ id: 2, run_id: 2, direction: 'out', kind: 'question', at, run_name: 'dev', notify: 'uds:/tmp/agent.sock', message: 'Question?' });
  await bridge.handleEvent({ id: 3, run_id: 3, direction: 'out', kind: 'blocked', at, run_name: 'dev', message: 'Blocked' });
  assert.deepEqual(room.all().map(item => item.thread), ['dot:dot2', 'session:uds:/tmp/agent.sock', 'dot:dot1']);
  assert.equal(bridge.threads().find(item => item.kind === 'session').title, 'Session agent');
});

test('session threads disappear when their last event is older than 24 hours', async () => {
  const now = Date.parse('2026-12-04T20:00:00Z');
  const { bridge } = setup(async args => args[0] === 'dot' ? JSON.stringify([dot]) : '[]', { now: () => now });
  await bridge.refresh();
  await bridge.handleEvent({ id: 1, run_id: 1, direction: 'out', kind: 'started', at: '2026-12-03T19:59:59Z', notify: 'claude-older', message: 'start' });
  assert.equal(bridge.threads().some(item => item.kind === 'session'), false);
  await bridge.handleEvent({ id: 2, run_id: 2, direction: 'out', kind: 'started', at: '2026-12-04T19:59:59Z', notify: 'claude-newer', message: 'start' });
  assert.equal(bridge.threads().filter(item => item.kind === 'session').length, 1);
});

test('room-launched run stays attached to its launching dot thread', async () => {
  const launched = [];
  const { bridge, room } = setup(async args => args[0] === 'dot' ? JSON.stringify([dot, scout]) : JSON.stringify([{ name: 'dev' }]),
    { detached: args => launched.push(args), now: () => 1000 });
  await bridge.refresh();
  await bridge.postHuman('Guest', '@dev check', 'dot:dot2');
  await bridge.handleEvent({ id: 1, run_id: 125, direction: 'out', kind: 'started', run_name: 'dev', at: new Date(1000).toISOString(), notify: 'uds:/tmp/else.sock', message: `dev@workspace: ${launched[0][2]}` });
  await bridge.handleEvent({ id: 2, run_id: 125, direction: 'out', kind: 'question', run_name: 'dev', message: 'Need input?' });
  assert.equal(bridge.state.runs['125'].thread, 'dot:dot2');
  assert.equal(room.get(room.latest()).thread, 'dot:dot2');
});

test('cross-dot mention sends with author and logs a system line in the source thread', async () => {
  const calls = [];
  const { bridge, room } = setup(async args => {
    calls.push(args);
    if (args[0] === 'dot' && args[1] === 'list') return JSON.stringify([dot, scout]);
    if (args[0] === 'personas') return '[]';
    return JSON.stringify({ id: 42 });
  });
  await bridge.refresh();
  await bridge.postHuman('Guest', '@Scout inspect this', 'dot:dot1');
  assert.deepEqual(calls.at(-1), ['dot', 'say', 'Scout', 'inspect this', '--author', 'Guest', '--json']);
  assert.equal(room.get(2).text, 'Sent to Scout');
  assert.equal(room.get(2).thread, 'dot:dot1');
  assert.equal(bridge.state.sent.dot2, undefined);
});

test('dot polling omits own sent inbound by message ID but imports other authored inbound', async () => {
  let poll = 0;
  const { bridge, room } = setup(async args => {
    if (args[0] === 'dot' && args[1] === 'list') return JSON.stringify([dot]);
    if (args[0] === 'personas') return '[]';
    if (args[0] === 'dot' && args[1] === 'say') return JSON.stringify({ id: 6 });
    return JSON.stringify(++poll === 1 ? [{ id: 5 }] : [
      { id: 6, direction: 'in', author: 'Guest', text: 'Hello' },
      { id: 7, direction: 'in', author: 'Elsewhere', text: 'Another channel' },
    ]);
  });
  await bridge.pollDots();
  await bridge.postHuman('Guest', 'Hello', 'dot:dot1');
  await bridge.pollDots();
  assert.equal(room.latest(), 2);
  assert.equal(room.get(2).author, 'Elsewhere');
});

test('session thread rejects plain text and accepts reply to an agent in that thread', async () => {
  const calls = [];
  const { bridge, room } = setup(async args => { calls.push(args); return args[0] === 'dot' ? JSON.stringify([dot]) : '[]'; });
  await bridge.refresh();
  await bridge.handleEvent({ id: 1, run_id: 125, direction: 'out', kind: 'question', run_name: 'dev', notify: 'uds:/tmp/sock', at: new Date().toISOString(), message: 'Need input?' });
  const thread = 'session:uds:/tmp/sock';
  await assert.rejects(bridge.postHuman('Guest', 'plain', thread), /Read-only/);
  assert.equal(room.latest(), 1);
  await bridge.postHuman('Guest', 'Yes', thread, 1);
  assert.deepEqual(calls.at(-1), ['say', '125', 'Yes']);
  await bridge.postHuman('Guest', '@dev#125 Continue', thread);
  assert.deepEqual(calls.at(-1), ['say', '125', 'Continue']);
  await assert.rejects(bridge.postHuman('Guest', 'wrong thread', 'dot:dot1', 1), /Reply target not found/);
  await assert.rejects(bridge.postHuman('Guest', '@dev#999 Other run', thread), /Agent is not in this session/);
});

test('session threads use the address name and latest started task as their title and subtitle', async () => {
  const { bridge } = setup(async () => '[]');
  const at = new Date().toISOString();
  await bridge.handleEvent({ id: 1, run_id: 125, direction: 'out', kind: 'started', run_name: 'dev', notify: 'uds:/run/user/1000/cc-socks/2315674.sock', at, message: 'dev@repo: old task' });
  await bridge.handleEvent({ id: 2, run_id: 126, direction: 'out', kind: 'started', run_name: 'dev', notify: 'claude-1a2b3c4d', at, message: 'dev@repo: fix the sitemap' });
  const sessions = bridge.threads().filter(thread => thread.kind === 'session');
  assert.deepEqual(sessions.map(({ title, subtitle }) => [title, subtitle]), [
    ['Session 2315674', 'old task'],
    ['Session 1a2b3c4d', 'fix the sitemap'],
  ]);
});

test('session title and task are clipped, with a fallback when no started task exists', async () => {
  const { bridge } = setup(async () => '[]');
  const at = new Date().toISOString();
  await bridge.handleEvent({ id: 1, run_id: 125, direction: 'out', kind: 'started', run_name: 'dev', notify: 'very-long-session-identifier-that-needs-clipping.sock', at, message: `dev@repo: ${'x'.repeat(90)}` });
  await bridge.handleEvent({ id: 2, run_id: 126, direction: 'out', kind: 'question', run_name: 'dev', notify: 'uds:/tmp/no-task.sock', at, message: 'Need input?' });
  const sessions = bridge.threads().filter(thread => thread.kind === 'session');
  const clipped = sessions.find(thread => thread.id.endsWith('very-long-session-identifier-that-needs-clipping.sock'));
  const fallback = sessions.find(thread => thread.id.endsWith('uds:/tmp/no-task.sock'));
  assert.equal(clipped.title.length, 24);
  assert.equal(clipped.subtitle.length, 80);
  assert.equal(fallback.subtitle, 'Agent session');
});

test('cross-dot sent message appears through target dot polling', async () => {
  const { bridge, room } = setup(async args => {
    if (args[0] === 'dot' && args[1] === 'list') return JSON.stringify([dot, scout]);
    if (args[0] === 'personas') return '[]';
    if (args[0] === 'dot' && args[1] === 'say') return JSON.stringify({ id: 42 });
    if (args[0] === 'duty' && !args.includes('--after')) return JSON.stringify([{ id: 5 }]);
    if (args[0] === 'duty' && args[2] === 'home2') return JSON.stringify([{ id: 42, direction: 'in', author: 'Guest', text: 'inspect this', at: new Date().toISOString() }]);
    return '[]';
  });
  await bridge.pollDots();
  await bridge.postHuman('Guest', '@Scout inspect this', 'dot:dot1');
  await bridge.pollDots();
  assert.equal(room.get(3).thread, 'dot:dot2');
  assert.equal(room.get(3).text, 'inspect this');
  assert.equal(room.get(3).author, 'Guest');
});

test('General dot choice survives adding another dot and a bridge restart', async () => {
  let dots = [dot];
  const cli = async args => args[0] === 'dot' ? JSON.stringify(dots) : '[]';
  const { bridge, room, settings } = setup(cli);
  await bridge.refresh();
  dots = [scout, dot];
  await bridge.refresh();
  assert.equal(bridge.mainId(), 'dot:dot1');
  const restarted = createBridge({ settings, room, cli, detached: () => {} });
  await restarted.refresh();
  assert.equal(restarted.mainId(), 'dot:dot1');
});

test('invalid configured General dot is rejected during refresh', async () => {
  const cli = async args => args[0] === 'dot' ? JSON.stringify([dot]) : '[]';
  const { settings, room } = setup(cli);
  settings.dot = 'Missing';
  const configured = createBridge({ settings, room, cli, detached: () => {} });
  await assert.rejects(configured.refresh(), /CREWBOSS_DOT=Missing/);
});

const dutyRound = (id, overrides = {}) => ({
  id, duty_id: 'duty1', started_at: '2026-12-04T18:15:00Z', finished_at: null,
  status: 'running', summary: '', actions: [], deep: false, tier: 'medium', model: 'fake:model',
  duty: { id: 'duty1', title: 'Improve traffic', role: 'responsibility', persona: 'writer' },
  dot: { id: 'dot2', name: 'Scout' }, ...overrides,
});

test('duty round feed updates a running round in place when it finishes', async () => {
  let time = Date.parse('2026-12-04T18:15:10Z');
  let feed = [dutyRound(72)];
  const calls = [];
  const { bridge, room, settings } = setup(async args => {
    if (args[0] === 'dot') return JSON.stringify([dot, { id: 'dot2', name: 'Scout' }]);
    if (args[0] === 'personas') return '[]';
    calls.push(args);
    return JSON.stringify(feed);
  }, { now: () => time });
  await bridge.refresh();
  await bridge.pollRounds();
  assert.deepEqual(calls[0], ['duty', 'runs', '--limit', '30', '--json']);
  assert.equal(room.all().length, 1);
  assert.equal(room.getByKey('round:72').round.status, 'running');
  const id = room.getByKey('round:72').id;
  time += 5000;
  feed = [dutyRound(72, { status: 'ok', finished_at: '2026-12-04T18:24:00Z', summary: 'Traffic improved.', actions: ['Published report'] })];
  await bridge.pollRounds();
  assert.deepEqual(calls[1], ['duty', 'runs', '--changed-since', '2026-12-04T18:15:05.000Z', '--limit', '200', '--json']);
  assert.equal(room.all().length, 1);
  assert.equal(room.getByKey('round:72').id, id);
  assert.equal(room.getByKey('round:72').round.summary, 'Traffic improved.');
  await bridge.pollRounds();
  assert.equal(fs.readFileSync(settings.roomPath, 'utf8').trim().split('\n').length, 2);
});

test('duty rounds route to their dot or General and use home and responsibility authors', async () => {
  const { bridge, room } = setup(async args => {
    if (args[0] === 'dot') return JSON.stringify([dot, { id: 'dot2', name: 'Scout' }]);
    if (args[0] === 'personas') return '[]';
    return JSON.stringify([
      dutyRound(72),
      dutyRound(73, { duty: { id: 'home', title: 'Home', role: 'home', persona: null } }),
      dutyRound(74, { dot: null }),
    ]);
  });
  await bridge.refresh();
  await bridge.pollRounds();
  assert.deepEqual(room.all().map(item => [item.thread, item.author]), [
    ['dot:dot2', 'Improve traffic'], ['dot:dot2', 'Scout round'], ['dot:dot1', 'Improve traffic'],
  ]);
  assert.equal(room.getByKey('round:73').round.role, 'home');
});

test('running duty rounds count toward working presence and thread rounds_running', async () => {
  const { bridge } = setup(async args => {
    if (args[0] === 'dot') return JSON.stringify([dot, { id: 'dot2', name: 'Scout' }]);
    if (args[0] === 'personas') return '[]';
    return JSON.stringify([dutyRound(72)]);
  });
  await bridge.refresh();
  await bridge.pollRounds();
  await bridge.handleEvent({ id: 1, run_id: 50, direction: 'out', kind: 'started', run_name: 'writer',
    dot: { id: 'dot2', name: 'Scout' }, at: '2026-12-04T18:16:00Z', message: 'Started' });
  const scoutThread = bridge.threads().find(item => item.id === 'dot:dot2');
  assert.equal(scoutThread.rounds_running, 1);
  assert.equal(scoutThread.working_runs, 2);
  assert.equal(bridge.presence().working.find(item => item.round_id === 72).thread, 'dot:dot2');
});

test('room log replay keeps the latest line for each round key', () => {
  const cwd = directory();
  const file = `${cwd}/room.jsonl`;
  const room = createRoom(file);
  room.append({ key: 'round:72', author_kind: 'round', text: 'working' });
  room.append({ key: 'round:72', author_kind: 'round', text: 'finished' });
  assert.equal(fs.readFileSync(file, 'utf8').trim().split('\n').length, 2);
  const replayed = createRoom(file);
  assert.equal(replayed.all().length, 1);
  assert.equal(replayed.getByKey('round:72').text, 'finished');
  assert.equal(replayed.latest(), 1);
});
