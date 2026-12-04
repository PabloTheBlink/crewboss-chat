import test from 'node:test';
import assert from 'node:assert/strict';
import { routeMessage, resolveDefaultDot } from '../src/routing.js';

const dots = [{ id: 'dot1', name: 'Nova' }, { id: 'dot2', name: 'Orbit' }];
const personas = [{ name: 'dev' }, { name: 'writer' }];
const human = (text, threadDot = dots[0], reply, session = false) => routeMessage({ message: { author: 'Guest', author_kind: 'human', text }, reply, dots, personas, threadDot, session });

test('plain text routes to the current thread dot', () => {
  assert.deepEqual(human('Hello', dots[1]).actions, [{ type: 'dot', dot: dots[1], text: 'Hello' }]);
  assert.equal(resolveDefaultDot(dots, 'DOT2').dot, dots[1]);
});
test('dot mention routes to another dot with a cross-thread marker', () => {
  assert.deepEqual(human('@oRbIt check this').actions, [{ type: 'dot', dot: dots[1], text: 'check this', crossThread: true }]);
});
test('reply to a dot stays in the current thread', () => {
  assert.deepEqual(human('Yes', dots[0], { author_kind: 'dot', author: 'Orbit' }).actions, [{ type: 'dot', dot: dots[0], text: 'Yes' }]);
});
test('persona mention launches an attributed agent', () => {
  assert.deepEqual(human('@dev inspect').actions, [{ type: 'agent', persona: 'dev', task: 'inspect\n\n(Requested by Guest in chat.)', requestedBy: 'Guest' }]);
});
test('specific run mention routes to say', () => {
  assert.deepEqual(human('@DEV#123 check').actions, [{ type: 'run', runId: 123, text: 'check' }]);
});
test('reply to an agent routes to its run', () => {
  assert.deepEqual(human('Done', dots[0], { author_kind: 'agent', run_id: 125 }).actions, [{ type: 'run', runId: 125, text: 'Done' }]);
});
test('session thread rejects plain text and accepts agent replies', () => {
  assert.match(human('Hello', undefined, undefined, true).error, /Read-only/);
  assert.deepEqual(human('Done', undefined, { author_kind: 'agent', run_id: 125 }, true).actions, [{ type: 'run', runId: 125, text: 'Done' }]);
  assert.deepEqual(human('@dev#125 Done', undefined, undefined, true).actions, [{ type: 'run', runId: 125, text: 'Done' }]);
});
test('bot output is never forwarded by mention', () => {
  assert.deepEqual(routeMessage({ message: { author_kind: 'dot', author: 'Nova', text: '@Orbit help' }, dots, personas, threadDot: dots[0] }).actions, []);
  assert.deepEqual(routeMessage({ message: { author_kind: 'agent', author: 'dev #123', text: '@Nova help' }, dots, personas, threadDot: dots[0] }).actions, []);
});
test('unknown mention stays plain text for the current dot', () => {
  assert.deepEqual(human('@unknown hello').actions, [{ type: 'dot', dot: dots[0], text: '@unknown hello' }]);
});

test('dot mention supports names containing spaces', () => {
  const named = { id: 'dot3', name: 'Research Desk' };
  const result = routeMessage({ message: { author: 'Guest', author_kind: 'human', text: '@Research Desk review this' }, dots: [...dots, named], personas, threadDot: dots[0] });
  assert.deepEqual(result.actions, [{ type: 'dot', dot: named, text: 'review this', crossThread: true }]);
});
