import * as fs from 'node:fs';
import { spawn as nodeSpawn } from 'node:child_process';
import { cliArgs, runCrewboss, runDetached } from './crewboss.js';
import { readState, writeState } from './state.js';
import { resolveDefaultDot, routeMessage } from './routing.js';

const array = (value, label) => {
  const parsed = JSON.parse(value);
  if (!Array.isArray(parsed)) throw new Error(`crewboss ${label} did not return an array.`);
  return parsed;
};
const humanAuthor = value => String(value ?? '').replace(/[\s\p{Cc}]+/gu, ' ').trim().slice(0, 80).trim() || 'User';
const dotThread = dot => `dot:${dot.id}`;
const sessionThread = notify => `session:${notify}`;
const sessionTitle = notify => {
  let segment = String(notify).split(/[\\/]/).at(-1).replace(/\.[^.]*$/, '');
  segment = segment.replace(/^claude-/, '');
  return `Session ${segment}`.slice(0, 24);
};
const sessionTask = messages => {
  const started = messages.filter(message => message.kind === 'started').at(-1);
  const text = String(started?.text || '');
  const separator = text.indexOf(': ');
  return (separator < 0 ? '' : text.slice(separator + 2)).replace(/[\r\n\s]+/g, ' ').trim().slice(0, 80) || 'Agent session';
};

export function finishedText(event, cwd, fileSystem = fs) {
  const status = String(event.message || '');
  const match = /answer:\s+([^\s,]+)/.exec(status);
  if (!match) return status;
  try {
    const root = fileSystem.realpathSync(cwd);
    const file = fileSystem.realpathSync(match[1]);
    if (!file.startsWith(`${root}/`)) return status;
    const answer = fileSystem.readFileSync(file, 'utf8');
    return `${status}\n\n${answer.length > 1500 ? `${answer.slice(0, 1500)}…` : answer}`;
  } catch (error) {
    if (error.code === 'ENOENT') return status;
    throw error;
  }
}

export function createBridge({ settings, room, cli = args => runCrewboss(settings, args),
  detached = args => runDetached(settings, args), spawn = nodeSpawn,
  now = Date.now, sleep, log = console.error, fileSystem = fs } = {}) {
  const state = readState(settings.statePath, fileSystem);
  state.sent ||= {};
  state.sessions ||= {};
  const save = () => writeState(settings.statePath, state, fileSystem);
  let dots = [], personas = [], stopped = false;
  let lastRefresh = 0, pollTimer, roundTimer, lastRoundPoll, follower, backoffTimer, backoffResolve, polling = false, pollingRounds = false;
  const wait = sleep || (ms => new Promise(resolve => { backoffResolve = resolve; backoffTimer = setTimeout(resolve, ms); }));
  const thinking = new Map();
  const presenceListeners = new Set(), threadListeners = new Set();
  let lastThreads = '';
  const mainDot = () => resolveDefaultDot(dots, settings.dot).dot || dots.find(dot => dot.id === state.mainDotId) || dots[0];
  const mainId = () => mainDot() ? dotThread(mainDot()) : null;
  const normalizedThread = message => message.thread || mainId();
  const runningRounds = () => room.all().filter(message => message.author_kind === 'round' && message.round?.status === 'running');
  const presence = () => ({
    thinking: [...thinking.values()].map(item => ({ name: item.name, id: item.id, thread: item.thread })),
    working: [
      ...Object.entries(state.runs).filter(([, run]) => run.working).map(([id, run]) => ({ run_id: Number(id), name: `${run.persona} #${id}`, thread: run.thread || mainId() })),
      ...runningRounds().map(message => ({ round_id: message.round.id, name: message.author, thread: normalizedThread(message) })),
    ],
  });
  const threads = () => {
    const all = room.all();
    const latest = new Map();
    for (const message of all) if (message.round?.status !== 'skipped') latest.set(normalizedThread(message), message);
    const value = dots.map(dot => {
      const id = dotThread(dot), message = latest.get(id);
      return { id, kind: 'dot', title: dot.id === mainDot()?.id ? 'General' : dot.name,
        subtitle: dot.id === mainDot()?.id ? dot.name : '', main: dot.id === mainDot()?.id,
        status: dot.status ?? null, status_at: dot.status_at ?? null, paused: Boolean(dot.paused_at), paused_at: dot.paused_at ?? null,
        last_message: message ? { id: message.id, at: message.at, author: message.author, text: String(message.text || '').slice(0, 120) } : null,
        thinking: thinking.has(dot.id), rounds_running: runningRounds().filter(message => normalizedThread(message) === id).length,
        working_runs: Object.values(state.runs).filter(run => run.working && (run.thread || mainId()) === id).length + runningRounds().filter(message => normalizedThread(message) === id).length };
    });
    for (const [notify, at] of Object.entries(state.sessions)) {
      if (now() - Date.parse(at) > 86400000) continue;
      const id = sessionThread(notify), message = latest.get(id);
      value.push({ id, kind: 'session', title: sessionTitle(notify), subtitle: sessionTask(all.filter(item => normalizedThread(item) === id)), main: false,
        status: null, status_at: null,
        last_message: message ? { id: message.id, at: message.at, author: message.author, text: String(message.text || '').slice(0, 120) } : null,
        thinking: false, rounds_running: 0, working_runs: Object.values(state.runs).filter(run => run.working && (run.thread || mainId()) === id).length });
    }
    value.sort((a, b) => Number(b.main) - Number(a.main) || Math.max(Date.parse(b.last_message?.at) || 0, Date.parse(b.status_at) || 0) - Math.max(Date.parse(a.last_message?.at) || 0, Date.parse(a.status_at) || 0));
    return value;
  };
  const emitThreads = () => {
    const value = threads(), serialized = JSON.stringify(value);
    if (serialized === lastThreads) return;
    lastThreads = serialized;
    for (const listener of threadListeners) listener(value);
  };
  const emitPresence = () => { const value = presence(); for (const listener of presenceListeners) listener(value); emitThreads(); };
  room.subscribe(emitThreads);
  const expireThinking = () => {
    let changed = false;
    for (const [id, value] of thinking) if (value.until <= now()) { thinking.delete(id); changed = true; }
    if (changed) emitPresence();
  };
  const refresh = async () => {
    dots = array(await cli(['dot', 'list', '--json']), 'dot list');
    if (settings.dot && !resolveDefaultDot(dots, settings.dot).dot) throw new Error(resolveDefaultDot(dots, settings.dot).reason);
    personas = array(await cli(['personas', 'list', '--json']), 'personas list');
    if (mainDot()?.id !== state.mainDotId) { state.mainDotId = mainDot()?.id; save(); }
    lastRefresh = now();
    emitThreads();
  };
  const route = async (message, reply) => {
    const thread = normalizedThread(message);
    const threadDot = dots.find(dot => dotThread(dot) === thread);
    const plan = routeMessage({ message, reply, dots, personas, threadDot, session: thread?.startsWith('session:') });
    if (plan.error) throw Object.assign(new Error(plan.error), { status: 400 });
    for (const action of plan.actions) {
      try {
        if (action.type === 'dot') {
          const result = await cli(['dot', 'say', action.dot.name, action.text, '--author', humanAuthor(message.author), '--json']);
          try {
            const sent = JSON.parse(result);
            if (Number.isInteger(sent.id) && !action.crossThread) (state.sent[action.dot.id] ||= []).push(sent.id);
            save();
          } catch { /* Older fake runners may not return a message ID. */ }
          if (!action.dot.paused_at) {
            thinking.set(action.dot.id, { id: action.dot.id, name: action.dot.name, thread: dotThread(action.dot), until: now() + 600000 });
            emitPresence();
          }
          if (action.crossThread) room.append({ thread, author: 'Chat', author_kind: 'system', text: `Sent to ${action.dot.name}` });
        } else if (action.type === 'run') await cli(['say', String(action.runId), action.text]);
        else {
          state.pending.push({ persona: action.persona, task: action.task, at: now(), requestedBy: action.requestedBy, thread });
          save();
          detached(['agent', action.persona, action.task]);
          room.append({ thread, author: 'Chat', author_kind: 'system', text: `Launched ${action.persona}` });
        }
      } catch (error) {
        room.append({ thread, author: 'Chat', author_kind: 'system', text: `Could not send to ${action.type === 'dot' ? action.dot.name : action.type === 'run' ? `run #${action.runId}` : action.persona}: ${error.message}` });
      }
    }
  };
  const pollDots = async () => {
    if (polling) return;
    polling = true;
    try {
      if (!lastRefresh || now() - lastRefresh >= 60000) await refresh();
      expireThinking();
      for (const dot of dots) {
        if (!dot.home_duty_id) continue;
        try {
          const first = state.dots[dot.id] === undefined;
          const cursor = state.dots[dot.id] ?? 0;
          const args = ['duty', 'messages', dot.home_duty_id];
          if (!first && cursor > 0) args.push('--after', String(cursor));
          args.push('--limit', first ? '1' : '100', '--json');
          const messages = array(await cli(args), 'duty messages');
          if (first) {
            state.dots[dot.id] = Math.max(0, ...messages.map(item => Number(item.id) || 0));
            state.sent[dot.id] = (state.sent[dot.id] || []).filter(id => id > state.dots[dot.id]);
            save();
            continue;
          }
          for (const item of messages) {
            if (Number(item.id) <= state.dots[dot.id]) continue;
            if (item.direction === 'out') {
              room.append({ thread: dotThread(dot), at: item.at, author: dot.name, author_kind: 'dot', text: String(item.text || ''), kind: item.kind });
              if (thinking.delete(dot.id)) emitPresence();
            } else if (item.direction === 'in') {
              const sent = state.sent[dot.id] || [];
              if (sent.includes(Number(item.id))) state.sent[dot.id] = sent.filter(id => id !== Number(item.id));
              else room.append({ thread: dotThread(dot), at: item.at, author: item.author == null ? 'User' : humanAuthor(item.author),
                author_kind: 'human', ...(item.author == null ? { via: 'other' } : {}), text: String(item.text || ''), kind: item.kind });
            }
            state.dots[dot.id] = Number(item.id);
            save();
          }
        } catch (error) {
          log(`Chat dots: ${dot.name}: ${error.message}`);
        }
      }
    } finally { polling = false; }
  };
  const pollRounds = async () => {
    if (pollingRounds) return;
    pollingRounds = true;
    const polledAt = now();
    try {
      const args = ['duty', 'runs'];
      if (lastRoundPoll !== undefined) args.push('--changed-since', new Date(Math.max(0, lastRoundPoll - 5000)).toISOString());
      args.push('--limit', lastRoundPoll === undefined ? '30' : '200', '--json');
      const rounds = array(await cli(args), 'duty runs');
      let changed = false;
      for (const item of rounds) {
        if (!Number.isSafeInteger(item.id) || !item.duty) continue;
        const thread = item.dot?.id ? `dot:${item.dot.id}` : mainId();
        const author = item.duty.role === 'home' ? `${item.dot?.name || 'General'} round` : String(item.duty.title || 'Duty');
        const key = `round:${item.id}`;
        const previous = room.getByKey(key);
        const message = room.append({ key, thread, at: item.started_at, author, author_kind: 'round',
          text: String(item.summary || ''), round: { id: item.id, status: item.status, started_at: item.started_at,
            finished_at: item.finished_at, summary: String(item.summary || ''), actions: Array.isArray(item.actions) ? item.actions.map(String) : [],
            persona: item.duty.persona ?? null, model: item.model ?? null, deep: Boolean(item.deep), role: item.duty.role } });
        if (previous !== message) changed = true;
      }
      lastRoundPoll = polledAt;
      if (changed) emitPresence();
    } finally { pollingRounds = false; }
  };
  const handleEvent = async event => {
    if (!event || !Number.isInteger(event.id) || event.id <= state.eventId) return;
    if (event.direction === 'out' && typeof event.notify === 'string' && !event.notify.startsWith('duty:'))
      state.sessions[event.notify] = event.at || new Date(now()).toISOString();
    if (event.direction !== 'out' || !Number.isInteger(event.run_id) || !['started', 'question', 'blocked', 'finished'].includes(event.kind)) {
      state.eventId = event.id; save(); emitThreads(); return;
    }
    const id = String(event.run_id);
    const persona = event.run_name || state.runs[id]?.persona || 'agent';
    let pending;
    if (event.kind === 'started') {
      const time = Date.parse(event.at) || now();
      const index = state.pending.findIndex(item => item.persona.toLowerCase() === persona.toLowerCase() &&
        time >= item.at - 5000 && time <= item.at + 600000 && event.message?.endsWith(item.task));
      pending = index >= 0 ? state.pending.splice(index, 1)[0] : undefined;
    }
    const notify = typeof event.notify === 'string' ? event.notify : null;
    const thread = state.runs[id]?.thread || pending?.thread ||
      (event.dot?.id ? `dot:${event.dot.id}` : null) ||
      (notify && !notify.startsWith('duty:') ? sessionThread(notify) : mainId());
    if (thread?.startsWith('session:')) state.sessions[thread.slice(8)] = event.at || new Date(now()).toISOString();
    if (event.kind === 'started') state.runs[id] = { persona, working: true, started: event.at, requestedBy: pending?.requestedBy, thread };
    else if (event.kind === 'finished') state.runs[id] = { ...(state.runs[id] || { persona }), working: false, thread };
    else if (!state.runs[id]) state.runs[id] = { persona, working: false, thread };
    save(); emitPresence();
    const text = event.kind === 'finished' ? finishedText(event, settings.cwd, fileSystem) : String(event.message || '');
    room.append({ thread, at: event.at, author: `${persona} #${id}`, author_kind: 'agent', run_id: Number(id), text, kind: event.kind });
    state.eventId = event.id;
    save();
  };
  const watchEvents = async () => {
    let delay = 1000;
    while (!stopped) {
      let child;
      try {
        const args = ['events', '--follow', '--all-sessions', '--json'];
        if (state.eventId) args.push('--since', String(state.eventId));
        child = spawn(settings.bin, cliArgs(settings, args), { cwd: settings.cwd, stdio: ['ignore', 'pipe', 'pipe'] });
        follower = child;
        let buffer = '', processing = Promise.resolve();
        const line = value => {
          if (!value.trim()) return;
          processing = processing.then(() => handleEvent(JSON.parse(value))).catch(error => log(`Chat events: ${error.message}`));
        };
        child.stdout.on('data', chunk => {
          buffer += chunk.toString();
          let index;
          while ((index = buffer.indexOf('\n')) >= 0) { line(buffer.slice(0, index)); buffer = buffer.slice(index + 1); }
        });
        child.stderr.on('data', chunk => log(`Chat events: ${String(chunk).trim()}`));
        await new Promise(resolve => { child.once('error', resolve); child.once('close', resolve); });
        if (buffer.trim()) line(buffer);
        await processing;
      } catch (error) { log(`Chat events: ${error.message}`); }
      finally { if (follower === child) follower = undefined; }
      if (stopped) break;
      await wait(delay);
      backoffTimer = undefined; backoffResolve = undefined;
      delay = Math.min(delay * 2, 60000);
    }
  };
  const start = async () => {
    await refresh();
    await pollDots();
    await pollRounds();
    pollTimer = setInterval(() => { pollDots().catch(error => log(`Chat dots: ${error.message}`)); }, 2000);
    roundTimer = setInterval(() => { pollRounds().catch(error => log(`Chat rounds: ${error.message}`)); }, 5000);
    watchEvents().catch(error => log(`Chat events: ${error.message}`));
  };
  const changeDot = async (ref, action, author) => {
    const dot = typeof ref === 'string' && ref.trim() ? resolveDefaultDot(dots, ref).dot : null;
    if (!dot) throw Object.assign(new Error('Dot not found.'), { status: 404 });
    JSON.parse(await cli(['dot', action, dot.id, '--json']));
    await refresh();
    if (action === 'pause' && thinking.delete(dot.id)) emitPresence();
    room.append({ thread: dotThread(dot), author: 'Chat', author_kind: 'system', text: `${dot.name} ${action === 'pause' ? 'paused' : 'resumed'} by ${humanAuthor(author)}` });
    return threads().find(item => item.id === dotThread(dot));
  };
  return {
    start, stop() { stopped = true; clearInterval(pollTimer); clearInterval(roundTimer); clearTimeout(backoffTimer); backoffResolve?.(); follower?.kill(); },
    refresh, pollDots, pollRounds, handleEvent, watchEvents, presence, threads, mainId,
    onPresence(listener) { presenceListeners.add(listener); return () => presenceListeners.delete(listener); },
    onThreads(listener) { threadListeners.add(listener); return () => threadListeners.delete(listener); },
    members() { expireThinking(); return { dots, personas, runs: Object.entries(state.runs).slice(-50).map(([id, run]) => ({ run_id: Number(id), name: `${run.persona} #${id}`, working: Boolean(run.working), thread: run.thread || mainId() })), ...presence() }; },
    async addDot(name) {
      const dot = JSON.parse(await cli(['dot', 'add', name, '--json']));
      await refresh();
      if (!dots.some(item => item.id === dot.id)) { dots.push(dot); emitThreads(); }
      return threads().find(item => item.id === dotThread(dot));
    },
    pauseDot(ref, author) { return changeDot(ref, 'pause', author); },
    resumeDot(ref, author) { return changeDot(ref, 'resume', author); },
    async postHuman(author, text, thread, replyTo) {
      if (!threads().some(item => item.id === thread)) throw Object.assign(new Error('Thread not found.'), { status: 400 });
      const reply = replyTo ? room.get(replyTo) : undefined;
      if (replyTo && (!reply || normalizedThread(reply) !== thread)) throw Object.assign(new Error('Reply target not found in this thread.'), { status: 400 });
      const plan = routeMessage({ message: { author: humanAuthor(author), author_kind: 'human', text }, reply, dots, personas,
        threadDot: dots.find(dot => dotThread(dot) === thread), session: thread.startsWith('session:') });
      if (plan.error) throw Object.assign(new Error(plan.error), { status: 400 });
      if (thread.startsWith('session:') && plan.actions.some(action => action.type !== 'run' || state.runs[action.runId]?.thread !== thread))
        throw Object.assign(new Error('Agent is not in this session.'), { status: 400 });
      const message = room.append({ thread, author: humanAuthor(author), author_kind: 'human', text, ...(replyTo ? { reply_to: replyTo } : {}) });
      await route(message, reply);
      return message;
    },
    state,
  };
}
