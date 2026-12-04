function mentions(text, dots, personas) {
  const found = [];
  const pattern = /(^|[^\w])@([a-z][\w-]*)(?:#([1-9]\d*))?/gi;
  for (const match of text.matchAll(pattern)) {
    const name = match[2].toLowerCase();
    const dot = dots.find(item => item.name?.toLowerCase() === name);
    const persona = personas.find(item => item.name?.toLowerCase() === name);
    if (match[3] && persona) found.push({ type: 'run', runId: Number(match[3]), start: match.index + match[1].length, end: match.index + match[0].length });
    else if (!match[3] && dot) found.push({ type: 'dot', dot, start: match.index + match[1].length, end: match.index + match[0].length });
    else if (!match[3] && persona) found.push({ type: 'agent', persona, start: match.index + match[1].length, end: match.index + match[0].length });
  }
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
  return { reason: dots.length ? 'Multiple dots are available. Set CREWBOSS_DOT=<name or id> to choose the default dot.' : 'No dot is available. Create one or set CREWBOSS_DOT=<name or id>.' };
}

// Actions are data; the caller performs CLI calls. State is explicit for easy testing.
export function routeMessage({ message, reply, dots = [], personas = [], defaultDot, forwards = 0, paused = false }) {
  const human = message.author_kind === 'human';
  const found = mentions(message.text, dots, personas);
  const text = withoutMentions(message.text, found);
  const actions = [];
  const addDot = dot => {
    if (dot && !(message.author_kind === 'dot' && dot.name?.toLowerCase() === message.author?.toLowerCase()))
      actions.push({ type: 'dot', dot, text });
  };
  const addRun = runId => {
    if (!(message.author_kind === 'agent' && Number(message.run_id) === runId)) actions.push({ type: 'run', runId, text });
  };

  if (human) {
    const run = found.find(item => item.type === 'run');
    if (run) addRun(run.runId);
    else if (reply?.author_kind === 'agent' && reply.run_id) addRun(Number(reply.run_id));
    else {
      for (const item of found) if (item.type === 'dot' && !actions.some(action => action.type === 'dot' && action.dot.id === item.dot.id)) addDot(item.dot);
      if (!actions.length && reply?.author_kind === 'dot') addDot(dots.find(dot => dot.name?.toLowerCase() === reply.author?.toLowerCase()));
      if (!actions.length) for (const item of found) if (item.type === 'agent' && !actions.some(action => action.type === 'agent' && action.persona === item.persona.name))
        actions.push({ type: 'agent', persona: item.persona.name, task: `${text}\n\n(Requested by ${message.author} in the group chat.)`, requestedBy: message.author });
      if (!actions.length && !found.length) {
        if (defaultDot?.dot) addDot(defaultDot.dot);
        else return { actions: [], forwards: 0, paused: false, system: defaultDot?.reason || resolveDefaultDot(dots).reason };
      }
    }
    return { actions: actions.filter(action => action.type === 'agent' || action.text), forwards: 0, paused: false };
  }
  if (message.author_kind === 'dot') {
    for (const item of found) {
      if (item.type === 'dot' && !actions.some(action => action.type === 'dot' && action.dot.id === item.dot.id)) addDot(item.dot);
      if (item.type === 'run' && !actions.some(action => action.type === 'run' && action.runId === item.runId)) addRun(item.runId);
    }
  } else if (message.author_kind === 'agent') {
    for (const item of found) if (item.type === 'dot' && !actions.some(action => action.type === 'dot' && action.dot.id === item.dot.id)) addDot(item.dot);
  }
  const ready = actions.filter(action => action.text);
  if (ready.length && forwards >= 5) return { actions: [], forwards, paused: true, system: paused ? undefined : 'Paused bot-to-bot forwarding after 5 messages; write anything to continue.' };
  return { actions: ready, forwards: forwards + (ready.length ? 1 : 0), paused };
}
