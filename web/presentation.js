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

export function typingLine(names, limit = 3) {
  const visible = names.slice(0, limit);
  if (names.length > limit) visible.push(`+${names.length - limit}`);
  return visible.join(' · ');
}

export function leadRunSummary(member) {
  const successful = member?.last_successful;
  return {
    summary: successful ? `${successful.status} · ${successful.summary || 'No summary'}` : '',
    failedAt: member?.latest_failed_at || null,
  };
}
