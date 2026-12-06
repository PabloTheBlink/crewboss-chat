import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { migrateLegacyState, readState } from '../src/state.js';

const fixture = fileURLToPath(new URL('./fixtures/state-dot.json', import.meta.url));

test('migrates persisted dot state, backs it up, and leaves the new format untouched on repeat', () => {
  const dir = fs.mkdtempSync('/tmp/crewboss-chat-state-');
  const file = `${dir}/state.json`;
  fs.copyFileSync(fixture, file);
  const original = fs.readFileSync(file, 'utf8');

  assert.equal(migrateLegacyState(file), true);
  assert.equal(fs.readFileSync(`${file}.pre-0.4.bak`, 'utf8'), original);
  assert.deepEqual(readState(file), {
    mainTeamId: 'team-old-a', teams: { 'team-old-a': 14, 'team-old-b': 9 }, eventId: 7,
    runs: {
      '101': { persona: 'worker', working: true, thread: 'team:team-old-b' },
      '102': { persona: 'worker', working: false, thread: 'session:/tmp/agent.sock' },
    }, pending: [], sent: { 'team-old-a': [15] }, sessions: {},
  });
  const migratedText = fs.readFileSync(file, 'utf8');
  assert.equal(migrateLegacyState(file), false);
  assert.equal(fs.readFileSync(file, 'utf8'), migratedText);
});
