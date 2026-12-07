import test from 'node:test';
import assert from 'node:assert/strict';
import { isConversationMessage, markAllRead, unreadConversationCount, visibleMessages } from '../web/presentation.js';

const messages = [
  { id: 1, author_kind: 'human' },
  { id: 2, author_kind: 'round' },
  { id: 3, author_kind: 'agent' },
  { id: 4, author_kind: 'team' },
  { id: 5, author_kind: 'member' },
  { id: 6, author_kind: 'system' },
];

test('default message filter hides activity and keeps conversation', () => {
  assert.deepEqual(visibleMessages(messages, false).map(message => message.id), [1, 4, 5]);
});

test('activity toggle shows conversation and activity entries', () => {
  assert.deepEqual(visibleMessages(messages, true), messages);
});

test('unread conversation count ignores round, agent, and system entries', () => {
  assert.equal(unreadConversationCount(messages, 1), 2);
});

test('mark all read advances every thread through its latest conversation message', () => {
  const reads = [];
  markAllRead([
    { id: 'team:a', last_message: { id: 12 } },
    { id: 'team:b', last_message: null },
  ], (id, messageId) => reads.push([id, messageId]));
  assert.deepEqual(reads, [['team:a', 12], ['team:b', 0]]);
});
