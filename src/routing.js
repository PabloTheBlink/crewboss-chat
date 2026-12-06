function mentions(text, teams, personas) {
  const matches = [];
  const candidates = [
    ...teams.map(team => ({ name: team.name, type: 'team', team })),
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

export function resolveDefaultTeam(teams, choice) {
  if (choice) {
    const team = teams.find(item => item.id?.toLowerCase() === choice.toLowerCase() || item.name?.toLowerCase() === choice.toLowerCase());
    return team ? { team } : { reason: `CREWBOSS_TEAM=${choice} does not match an available team.` };
  }
  if (teams.length === 1) return { team: teams[0] };
  return { reason: teams.length ? 'Multiple teams are available. Set CREWBOSS_TEAM=<name or id> to choose General.' : 'No team is available. Create one or set CREWBOSS_TEAM=<name or id>.' };
}

export function routeMessage({ message, reply, teams = [], personas = [], threadTeam, session = false }) {
  if (message.author_kind !== 'human') return { actions: [] };
  const found = mentions(message.text, teams, personas);
  const text = withoutMentions(message.text, found);
  const run = found.find(item => item.type === 'run');
  if (run) return { actions: text ? [{ type: 'run', runId: run.runId, text }] : [] };
  if (reply?.author_kind === 'agent' && reply.run_id)
    return { actions: text ? [{ type: 'run', runId: Number(reply.run_id), text }] : [] };
  if (session) return { actions: [], error: 'Read-only: reply to an agent to answer it.' };
  const team = found.find(item => item.type === 'team')?.team;
  if (team) return { actions: text ? [{ type: 'team', team, text, crossThread: team.id !== threadTeam?.id }] : [] };
  const agent = found.find(item => item.type === 'agent')?.persona;
  if (agent) return { actions: text ? [{ type: 'agent', persona: agent.name, task: `${text}\n\n(Requested by ${message.author} in chat.)`, requestedBy: message.author }] : [] };
  return threadTeam ? { actions: [{ type: 'team', team: threadTeam, text }] } : { actions: [], error: 'No team is available for this thread.' };
}
