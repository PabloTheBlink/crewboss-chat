function mentions(text, dots, personas) {
  const matches = [];
  const candidates = [
    ...dots.map(dot => ({ name: dot.name, type: 'dot', dot })),
    ...personas.map(persona => ({ name: persona.name, type: 'agent', persona })),
  ].filter(item => item.name);
  for (const candidate of candidates) {
    const escaped = candidate.name.replace(/[.*+?^${}()|[\]\\]/g, match => String.fromCharCode(92) + match);
    const pattern = new RegExp(`(^|[^\\p{L}\\p{N}_])@${escaped}(?:#([1-9]\\d*))?(?=$|[^\\p{L}\\p{N}_-])`, 'gimu');
    for (const match of text.matchAll(pattern)) {
      const start = match.index + match[1].length, end = match.index + match[0].length;
      if (match[2] && candidate.type !== 'agent') continue;
      matches.push(match[2] ? { type: 'run', runId: Number(match[2]), start, end } : { ...candidate, start, end });
    }
  }
  for (const match of text.matchAll(/(^|[^\p{L}\p{N}_])@[\p{L}][\p{L}\p{N}_-]*#([1-9]\d*)(?=$|[^\p{L}\p{N}_-])/gimu)) {
    matches.push({ type: 'run', runId: Number(match[2]), start: match.index + match[1].length, end: match.index + match[0].length });
  }
  matches.sort((a, b) => a.start - b.start || b.end - a.end);
  const found = [];
  for (const item of matches) if (!found.some(other => item.start < other.end && item.end > other.start)) found.push(item);
  return found;
}

function withoutMentions(text, found) {
  let result = text;
  for (const item of [...found].reverse()) result = result.slice(0, item.start) + result.slice(item.end);
  return result.replace(/[ \t]{2,}/g, ' ').trim();
}

export function resolveDefaultDot(dots, choice) {
  if (choice) {
    const dot = dots.find(item => item.id?.toLowerCase() === choice.toLowerCase() || item.name?.toLowerCase() === choice.toLowerCase());
    return dot ? { dot } : { reason: `CREWBOSS_DOT=${choice} does not match an available dot.` };
  }
  if (dots.length === 1) return { dot: dots[0] };
  return { reason: dots.length ? 'Multiple dots are available. Set CREWBOSS_DOT=<name or id> to choose General.' : 'No dot is available. Create one or set CREWBOSS_DOT=<name or id>.' };
}

export function routeMessage({ message, reply, dots = [], personas = [], threadDot, session = false }) {
  if (message.author_kind !== 'human') return { actions: [] };
  const found = mentions(message.text, dots, personas);
  const text = withoutMentions(message.text, found);
  const run = found.find(item => item.type === 'run');
  if (run) return { actions: text ? [{ type: 'run', runId: run.runId, text }] : [] };
  if (reply?.author_kind === 'agent' && reply.run_id)
    return { actions: text ? [{ type: 'run', runId: Number(reply.run_id), text }] : [] };
  if (session) return { actions: [], error: 'Read-only: reply to an agent to answer it.' };
  const dot = found.find(item => item.type === 'dot')?.dot;
  if (dot) return { actions: text ? [{ type: 'dot', dot, text, crossThread: dot.id !== threadDot?.id }] : [] };
  const agent = found.find(item => item.type === 'agent')?.persona;
  if (agent) return { actions: text ? [{ type: 'agent', persona: agent.name, task: `${text}\n\n(Requested by ${message.author} in chat.)`, requestedBy: message.author }] : [] };
  return threadDot ? { actions: [{ type: 'dot', dot: threadDot, text }] } : { actions: [], error: 'No dot is available for this thread.' };
}
