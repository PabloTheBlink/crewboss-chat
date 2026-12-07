export function isConversationMessage(message) {
  return ['human', 'team', 'member'].includes(message.author_kind);
}

export function visibleMessages(messages, showActivity) {
  return showActivity ? messages : messages.filter(isConversationMessage);
}

export function unreadConversationCount(messages, afterId = 0) {
  return messages.filter(message => isConversationMessage(message) && message.id > afterId).length;
}

export function markAllRead(threads, markRead) {
  for (const thread of threads) markRead(thread.id, thread.last_message?.id || 0);
}
