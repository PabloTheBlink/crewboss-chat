import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRoom } from '../src/room.js';

const fixture = fileURLToPath(new URL('./fixtures/room-dot.jsonl', import.meta.url));

test('migrates dot room threads and authors once with a backup', () => {
  const dir = fs.mkdtempSync('/tmp/crewboss-chat-room-');
  const file = `${dir}/room.jsonl`;
  fs.copyFileSync(fixture, file);
  const original = fs.readFileSync(file, 'utf8');

  const room = createRoom(file);
  assert.equal(fs.readFileSync(`${file}.pre-0.4.bak`, 'utf8'), original);
  assert.equal(room.get(1).thread, 'team:team-old-a');
  assert.equal(room.get(1).author_kind, 'team');
  assert.equal(room.get(2).thread, 'team:team-old-b');
  const migratedText = fs.readFileSync(file, 'utf8');
  createRoom(file);
  assert.equal(fs.readFileSync(file, 'utf8'), migratedText);
});
