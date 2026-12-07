import test from 'node:test';
import assert from 'node:assert/strict';
import { isConversationMessage, leadRunSummary, markAllRead, typingLine, unreadConversationCount, visibleMessages } from '../web/presentation.js';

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

test('typing line shows at most three names and the remaining count', () => {
  assert.equal(typingLine(['gala working…', 'dora working…', 'alex thinking…', 'Devetty round working…', 'Mia working…']),
    'gala working… · dora working… · alex thinking… · +2');
  assert.equal(typingLine(['gala working…']), 'gala working…');
});

test('lead header summary contains the successful status and only the failed attempt timestamp', () => {
  assert.deepEqual(leadRunSummary({
    last_successful: { status: 'issues', summary: 'Reviewed open issues' },
    latest_failed_at: '2026-12-07T10:00:00Z',
  }), { summary: 'issues · Reviewed open issues', failedAt: '2026-12-07T10:00:00Z' });
  assert.deepEqual(leadRunSummary({ latest_failed_at: '2026-12-07T10:00:00Z' }), {
    summary: '', failedAt: '2026-12-07T10:00:00Z',
  });
});
