import test from 'node:test';
import assert from 'node:assert/strict';
import { routeMessage, resolveDefaultDot } from '../src/routing.js';

const dots = [{ id: 'dot1', name: 'Nova' }, { id: 'dot2', name: 'Orbit' }];
const personas = [{ name: 'dev' }, { name: 'writer' }];
const human = (text, reply, extra = {}) => routeMessage({ message: { author: 'Guest', author_kind: 'human', text, ...extra }, reply, dots, personas, defaultDot: { dot: dots[0] } });
const bot = (kind, author, text, extra = {}) => routeMessage({ message: { author_kind: kind, author, text, ...extra }, dots, personas });

test('human plain text routes to the configured default dot', () => {
  assert.deepEqual(human('Hello').actions, [{ type: 'dot', dot: dots[0], text: 'Hello' }]);
  assert.equal(resolveDefaultDot(dots, 'DOT2').dot, dots[1]);
  assert.match(resolveDefaultDot(dots).reason, /CREWBOSS_DOT/);
});

test('human dot mention routes case insensitively and strips mention', () => {
  assert.deepEqual(human('@oRbIt check this').actions, [{ type: 'dot', dot: dots[1], text: 'check this' }]);
});

test('human reply to a dot routes to that dot', () => {
  assert.deepEqual(human('Yes', { author_kind: 'dot', author: 'Orbit' }).actions, [{ type: 'dot', dot: dots[1], text: 'Yes' }]);
});

test('human persona mention launches an agent with attribution', () => {
  assert.deepEqual(human('@dev inspect').actions, [{ type: 'agent', persona: 'dev', task: 'inspect\n\n(Requested by Guest in the group chat.)', requestedBy: 'Guest' }]);
});

test('human specific run mention routes to say', () => {
  assert.deepEqual(human('@DEV#123 check').actions, [{ type: 'run', runId: 123, text: 'check' }]);
});

test('human reply to an agent routes to its run', () => {
  assert.deepEqual(human('Done', { author_kind: 'agent', run_id: 125 }).actions, [{ type: 'run', runId: 125, text: 'Done' }]);
});

test('dot mention forwards to another dot', () => {
  assert.deepEqual(bot('dot', 'Nova', '@Orbit help').actions, [{ type: 'dot', dot: dots[1], text: 'help' }]);
});

test('dot mention answers a specific run but does not launch a persona', () => {
  assert.deepEqual(bot('dot', 'Nova', '@dev#123 answer').actions, [{ type: 'run', runId: 123, text: 'answer' }]);
  assert.deepEqual(bot('dot', 'Nova', '@dev inspect').actions, []);
});

test('agent event mention forwards to a dot', () => {
  assert.deepEqual(bot('agent', 'dev #123', '@Nova please check', { run_id: 123 }).actions, [{ type: 'dot', dot: dots[0], text: 'please check' }]);
});

test('multiple dot mentions forward once to each dot', () => {
  assert.deepEqual(human('@Nova @Orbit check').actions, [
    { type: 'dot', dot: dots[0], text: 'check' }, { type: 'dot', dot: dots[1], text: 'check' },
  ]);
});

test('self forwarding is prevented', () => {
  assert.deepEqual(bot('dot', 'Nova', '@Nova hello').actions, []);
  assert.deepEqual(bot('dot', 'Nova', '@dev#123 hello').actions.length, 1);
});

test('loop brake stops after five bot forwards and human message resets it', () => {
  let forwards = 0, paused = false;
  for (let index = 0; index < 5; index++) {
    const result = routeMessage({ message: { author_kind: 'dot', author: 'Nova', text: '@Orbit ping' }, dots, personas, forwards, paused });
    assert.equal(result.actions.length, 1);
    forwards = result.forwards; paused = result.paused;
  }
  const stopped = routeMessage({ message: { author_kind: 'dot', author: 'Nova', text: '@Orbit ping' }, dots, personas, forwards, paused });
  assert.equal(stopped.actions.length, 0);
  assert.match(stopped.system, /Paused bot-to-bot forwarding after 5 messages/);
  const again = routeMessage({ message: { author_kind: 'dot', author: 'Nova', text: '@Orbit ping' }, dots, personas, forwards, paused: true });
  assert.equal(again.system, undefined);
  const reset = routeMessage({ message: { author_kind: 'human', author: 'Guest', text: 'continue' }, dots, personas, defaultDot: { dot: dots[0] }, forwards, paused: true });
  assert.equal(reset.forwards, 0);
  assert.equal(reset.paused, false);
});

test('unknown mention stays plain text for the default dot', () => {
  assert.deepEqual(human('@unknown hello').actions, [{ type: 'dot', dot: dots[0], text: '@unknown hello' }]);
});

test('missing default dot yields a system explanation', () => {
  const result = routeMessage({ message: { author_kind: 'human', author: 'Guest', text: 'hello' }, dots, personas, defaultDot: resolveDefaultDot(dots) });
  assert.match(result.system, /CREWBOSS_DOT/);
});
