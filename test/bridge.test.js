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

test('dot polling skips authored in messages and appends out messages', async () => {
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
  assert.equal(room.latest(), 1);
  assert.equal(room.get(1).author, 'Nova');
  assert.equal(room.get(1).author_kind, 'dot');
  assert.equal(room.get(1).kind, 'question');
  assert.equal(readState(settings.statePath).dots.dot1, 7);
});

test('dot polling displays unauthored in messages from another channel without routing and skips authored in messages', async () => {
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
  assert.equal(room.latest(), 1);
  assert.deepEqual(room.get(1), {
    id: 1, at: '2026-01-01T00:00:00Z', author: 'User', author_kind: 'human',
    via: 'other', text: '@Nova external question', kind: undefined,
  });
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
  await bridge.postHuman('Guest', '@dev check');
  assert.deepEqual(launched[0], ['agent', 'dev', 'check\n\n(Requested by Guest in the group chat.)']);
  await bridge.handleEvent({ id: 1, run_id: 125, direction: 'out', kind: 'started', run_name: 'dev', at: new Date(1000).toISOString(), message: `dev@workspace: ${launched[0][2]}` });
  assert.equal(bridge.state.runs['125'].requestedBy, 'Guest');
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
  await bridge.postHuman(author, 'Hello');
  await bridge.postHuman('\n\u0000\t', 'Again');
  assert.equal(room.get(1).author, sanitized);
  assert.equal(room.get(2).author, 'User');
  assert.deepEqual(calls.filter(args => args[0] === 'dot' && args[1] === 'say'), [
    ['dot', 'say', 'Nova', 'Hello', '--author', sanitized],
    ['dot', 'say', 'Nova', 'Again', '--author', 'User'],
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
