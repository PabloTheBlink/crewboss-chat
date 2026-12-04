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
  now = Date.now, sleep, log = console.error,
  fileSystem = fs } = {}) {
  const state = readState(settings.statePath, fileSystem);
  const save = () => writeState(settings.statePath, state, fileSystem);
  let dots = [], personas = [], forwards = 0, paused = false, stopped = false;
  let lastRefresh = 0, pollTimer, follower, backoffTimer, backoffResolve, polling = false;
  const wait = sleep || (ms => new Promise(resolve => { backoffResolve = resolve; backoffTimer = setTimeout(resolve, ms); }));
  const thinking = new Map();
  const presenceListeners = new Set();
  const presence = () => ({ thinking: [...thinking.values()].map(item => ({ name: item.name, id: item.id })), working: Object.entries(state.runs).filter(([, run]) => run.working).map(([id, run]) => ({ run_id: Number(id), name: `${run.persona} #${id}` })) });
  const emitPresence = () => { const value = presence(); for (const listener of presenceListeners) listener(value); };
  const expireThinking = () => {
    let changed = false;
    for (const [id, value] of thinking) if (value.until <= now()) { thinking.delete(id); changed = true; }
    if (changed) emitPresence();
  };
  const route = async (message, reply) => {
    const plan = routeMessage({ message, reply, dots, personas, defaultDot: resolveDefaultDot(dots, settings.dot), forwards, paused });
    forwards = plan.forwards; paused = plan.paused;
    if (plan.system) room.append({ author: 'Chat', author_kind: 'system', text: plan.system });
    for (const action of plan.actions) {
      try {
        if (action.type === 'dot') {
          await cli(['dot', 'say', action.dot.name, action.text, '--author', humanAuthor(message.author)]);
          thinking.set(action.dot.id, { id: action.dot.id, name: action.dot.name, until: now() + 600000 });
          emitPresence();
        } else if (action.type === 'run') await cli(['say', String(action.runId), action.text]);
        else {
          state.pending.push({ persona: action.persona, task: action.task, at: now(), requestedBy: action.requestedBy });
          save();
          detached(['agent', action.persona, action.task]);
          room.append({ author: 'Chat', author_kind: 'system', text: `Launched ${action.persona}` });
        }
      } catch (error) {
        room.append({ author: 'Chat', author_kind: 'system', text: `Could not send to ${action.type === 'dot' ? action.dot.name : action.type === 'run' ? `run #${action.runId}` : action.persona}: ${error.message}` });
      }
    }
  };
  const refresh = async () => {
    dots = array(await cli(['dot', 'list', '--json']), 'dot list');
    personas = array(await cli(['personas', 'list', '--json']), 'personas list');
    lastRefresh = now();
    emitPresence();
  };
  const pollDots = async () => {
    if (polling) return;
    polling = true;
    try {
    if (!lastRefresh || now() - lastRefresh >= 60000) await refresh();
    expireThinking();
    for (const dot of dots) {
      if (!dot.home_duty_id) continue;
      const first = state.dots[dot.id] === undefined;
      const args = ['duty', 'messages', dot.home_duty_id];
      if (!first) args.push('--after', String(state.dots[dot.id]));
      args.push('--limit', first ? '1' : '100', '--json');
      const messages = array(await cli(args), 'duty messages');
      if (first) {
        state.dots[dot.id] = Math.max(0, ...messages.map(item => Number(item.id) || 0));
        save();
        continue;
      }
      for (const item of messages) {
        if (Number(item.id) <= state.dots[dot.id]) continue;
        if (item.direction === 'out') {
          const message = room.append({ at: item.at, author: dot.name, author_kind: 'dot', text: String(item.text || ''), kind: item.kind });
          if (thinking.delete(dot.id)) emitPresence();
          await route(message);
        } else if (item.direction === 'in' && item.author == null) {
          room.append({ at: item.at, author: 'User', author_kind: 'human', via: 'other', text: String(item.text || ''), kind: item.kind });
        }
        state.dots[dot.id] = Number(item.id);
        save();
      }
    }
    } finally { polling = false; }
  };
  const handleEvent = async event => {
    if (!event || !Number.isInteger(event.id) || event.id <= state.eventId) return;
    if (event.direction !== 'out' || !Number.isInteger(event.run_id) || !['started', 'question', 'blocked', 'finished'].includes(event.kind)) {
      state.eventId = event.id; save(); return;
    }
    const id = String(event.run_id);
    const persona = event.run_name || state.runs[id]?.persona || 'agent';
    if (event.kind === 'started') {
      const time = Date.parse(event.at) || now();
      const index = state.pending.findIndex(item => item.persona.toLowerCase() === persona.toLowerCase() &&
        time >= item.at - 5000 && time <= item.at + 600000 && event.message?.endsWith(item.task));
      const pending = index >= 0 ? state.pending.splice(index, 1)[0] : undefined;
      state.runs[id] = { persona, working: true, started: event.at, requestedBy: pending?.requestedBy };
      save(); emitPresence();
    } else if (event.kind === 'finished') {
      state.runs[id] = { ...(state.runs[id] || { persona }), working: false };
      save(); emitPresence();
    }
    const text = event.kind === 'finished' ? finishedText(event, settings.cwd, fileSystem) : String(event.message || '');
    const message = room.append({ at: event.at, author: `${persona} #${id}`, author_kind: 'agent', run_id: Number(id), text, kind: event.kind });
    if (event.kind !== 'started') await route(message);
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
    pollTimer = setInterval(() => { pollDots().catch(error => log(`Chat dots: ${error.message}`)); }, 2000);
    watchEvents().catch(error => log(`Chat events: ${error.message}`));
  };
  return {
    start, stop() { stopped = true; clearInterval(pollTimer); clearTimeout(backoffTimer); backoffResolve?.(); follower?.kill(); },
    refresh, pollDots, handleEvent, watchEvents, presence,
    onPresence(listener) { presenceListeners.add(listener); return () => presenceListeners.delete(listener); },
    members() { expireThinking(); return { dots, personas, runs: Object.entries(state.runs).slice(-50).map(([id, run]) => ({ run_id: Number(id), name: `${run.persona} #${id}`, working: Boolean(run.working) })), ...presence() }; },
    async postHuman(author, text, replyTo) {
      const reply = replyTo ? room.get(replyTo) : undefined;
      if (replyTo && !reply) throw new Error('Reply target not found.');
      const message = room.append({ author: humanAuthor(author), author_kind: 'human', text, ...(replyTo ? { reply_to: replyTo } : {}) });
      await route(message, reply);
      return message;
    },
    state,
  };
}
