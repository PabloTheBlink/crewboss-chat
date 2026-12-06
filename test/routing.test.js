import test from 'node:test';
import assert from 'node:assert/strict';
import { routeMessage, resolveDefaultTeam } from '../src/routing.js';

const teams = [{ id: 'team1', name: 'Nova' }, { id: 'team2', name: 'Orbit' }];
const personas = [{ name: 'dev' }, { name: 'writer' }];
const human = (text, threadTeam = teams[0], reply, session = false) => routeMessage({ message: { author: 'Guest', author_kind: 'human', text }, reply, teams, personas, threadTeam, session });

test('plain text routes to the current thread team', () => {
  assert.deepEqual(human('Hello', teams[1]).actions, [{ type: 'team', team: teams[1], text: 'Hello' }]);
  assert.equal(resolveDefaultTeam(teams, 'TEAM2').team, teams[1]);
});
test('team mention routes to another team with a cross-thread marker', () => {
  assert.deepEqual(human('@oRbIt check this').actions, [{ type: 'team', team: teams[1], text: 'check this', crossThread: true }]);
});
test('reply to a team stays in the current thread', () => {
  assert.deepEqual(human('Yes', teams[0], { author_kind: 'team', author: 'Orbit' }).actions, [{ type: 'team', team: teams[0], text: 'Yes' }]);
});
test('persona mention launches an attributed agent', () => {
  assert.deepEqual(human('@dev inspect').actions, [{ type: 'agent', persona: 'dev', task: 'inspect\n\n(Requested by Guest in chat.)', requestedBy: 'Guest' }]);
});
test('specific run mention routes to say', () => {
  assert.deepEqual(human('@DEV#123 check').actions, [{ type: 'run', runId: 123, text: 'check' }]);
});
test('reply to an agent routes to its run', () => {
  assert.deepEqual(human('Done', teams[0], { author_kind: 'agent', run_id: 125 }).actions, [{ type: 'run', runId: 125, text: 'Done' }]);
});
test('session thread rejects plain text and accepts agent replies', () => {
  assert.match(human('Hello', undefined, undefined, true).error, /Read-only/);
  assert.deepEqual(human('Done', undefined, { author_kind: 'agent', run_id: 125 }, true).actions, [{ type: 'run', runId: 125, text: 'Done' }]);
  assert.deepEqual(human('@dev#125 Done', undefined, undefined, true).actions, [{ type: 'run', runId: 125, text: 'Done' }]);
});
test('bot output is never forwarded by mention', () => {
  assert.deepEqual(routeMessage({ message: { author_kind: 'team', author: 'Nova', text: '@Orbit help' }, teams, personas, threadTeam: teams[0] }).actions, []);
  assert.deepEqual(routeMessage({ message: { author_kind: 'agent', author: 'dev #123', text: '@Nova help' }, teams, personas, threadTeam: teams[0] }).actions, []);
});
test('unknown mention stays plain text for the current team', () => {
  assert.deepEqual(human('@unknown hello').actions, [{ type: 'team', team: teams[0], text: '@unknown hello' }]);
});

test('team mention supports names containing spaces', () => {
  const named = { id: 'team3', name: 'Research Desk' };
  const result = routeMessage({ message: { author: 'Guest', author_kind: 'human', text: '@Research Desk review this' }, teams: [...teams, named], personas, threadTeam: teams[0] });
  assert.deepEqual(result.actions, [{ type: 'team', team: named, text: 'review this', crossThread: true }]);
});
