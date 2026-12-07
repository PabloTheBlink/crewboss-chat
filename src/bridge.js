import * as fs from 'node:fs';
import { spawn as nodeSpawn } from 'node:child_process';
import { cliArgs, runCrewboss, runDetached } from './crewboss.js';
import { migrateLegacyState, readState, writeState } from './state.js';
import { resolveDefaultTeam, routeMessage } from './routing.js';

const array = (value, label) => {
  const parsed = JSON.parse(value);
  if (!Array.isArray(parsed)) throw new Error(`crewboss ${label} did not return an array.`);
  return parsed;
};
const humanAuthor = value => String(value ?? '').replace(/[\s\p{Cc}]+/gu, ' ').trim().slice(0, 80).trim() || 'User';
const teamThread = team => `team:${team.id}`;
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
  const migratedLegacyState = migrateLegacyState(settings.statePath, fileSystem);
  const state = readState(settings.statePath, fileSystem);
  state.sent ||= {};
  state.sessions ||= {};
  const save = () => writeState(settings.statePath, state, fileSystem);
  let teams = [], personas = [], stopped = false;
  let lastRefresh = 0, pollTimer, roundTimer, lastRoundPoll, follower, backoffTimer, backoffResolve, polling = false, pollingRounds = false;
  const wait = sleep || (ms => new Promise(resolve => { backoffResolve = resolve; backoffTimer = setTimeout(resolve, ms); }));
  const thinking = new Map();
  const presenceListeners = new Set(), threadListeners = new Set();
  let lastThreads = '';
  const mainTeam = () => resolveDefaultTeam(teams, settings.team).team || teams.find(team => team.id === state.mainTeamId) || teams[0];
  const mainId = () => mainTeam() ? teamThread(mainTeam()) : null;
  const normalizedThread = message => message.thread || mainId();
  const runningRounds = () => room.all().filter(message => message.author_kind === 'round' && message.round?.status === 'running');
  const presence = () => ({
    thinking: [...thinking.values()].map(item => ({ name: item.name, id: item.id, thread: item.thread })),
    working: [
      ...Object.entries(state.runs).filter(([, run]) => run.working && run.running !== false).map(([id, run]) => ({ run_id: Number(id), name: `${run.persona} #${id}`, thread: run.thread || mainId() })),
      ...runningRounds().filter(message => message.round.running !== false).map(message => ({ round_id: message.round.id, name: message.author, thread: normalizedThread(message) })),
    ],
  });
  const threads = () => {
    const all = room.all();
    const latest = new Map();
    for (const message of all) if (['human', 'team', 'member'].includes(message.author_kind)) latest.set(normalizedThread(message), message);
    const value = teams.map(team => {
      const id = teamThread(team), message = latest.get(id);
      return { id, kind: 'team', title: team.id === mainTeam()?.id ? 'General' : team.name,
        subtitle: team.id === mainTeam()?.id ? team.name : '', main: team.id === mainTeam()?.id,
        header: { goal: team.goal || '', metric: team.metric, members: team.members, questions: team.questions, proposals: team.proposals },
        status: team.status ?? null, status_at: team.status_at ?? null, paused: Boolean(team.paused_at), paused_at: team.paused_at ?? null,
        last_message: message ? { id: message.id, at: message.at, author: message.author, text: String(message.text || '').slice(0, 120) } : null,
        thinking: thinking.has(team.id), rounds_running: runningRounds().filter(message => message.round.running !== false && normalizedThread(message) === id).length,
        working_runs: Object.values(state.runs).filter(run => run.working && run.running !== false && (run.thread || mainId()) === id).length + runningRounds().filter(message => message.round.running !== false && normalizedThread(message) === id).length };
    });
    for (const [notify, at] of Object.entries(state.sessions)) {
      if (now() - Date.parse(at) > 86400000) continue;
      const id = sessionThread(notify), message = latest.get(id);
      value.push({ id, kind: 'session', title: sessionTitle(notify), subtitle: sessionTask(all.filter(item => normalizedThread(item) === id)), main: false,
        status: null, status_at: null,
        last_message: message ? { id: message.id, at: message.at, author: message.author, text: String(message.text || '').slice(0, 120) } : null,
        thinking: false, rounds_running: 0, working_runs: Object.values(state.runs).filter(run => run.working && run.running !== false && (run.thread || mainId()) === id).length });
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
    const listed = array(await cli(['team', 'list', '--json']), 'team list');
    if (settings.team && !resolveDefaultTeam(listed, settings.team).team) throw new Error(resolveDefaultTeam(listed, settings.team).reason);
    const midnight = new Date(now());
    midnight.setHours(0, 0, 0, 0);
    const todayRuns = async () => {
      const runs = [];
      let after = 0;
      for (let page = 0; page < 100; page++) {
        const batch = array(await cli(['task', 'runs', '--after', String(after), '--changed-since', midnight.toISOString(), '--limit', '500', '--json']), 'task runs');
        runs.push(...batch);
        if (batch.length < 500) return runs;
        const lastId = Number(batch.at(-1)?.id);
        if (!Number.isSafeInteger(lastId) || lastId <= after) throw new Error('crewboss task runs cursor did not advance.');
        after = lastId;
      }
      throw new Error('crewboss task runs exceeded the daily page limit.');
    };
    const [views, work, recentMemberRuns, available] = await Promise.all([
      Promise.all(listed.map(async team => JSON.parse(await cli(['team', 'show', team.id, '--json'])))),
      todayRuns(),
      (async () => array(await cli(['task', 'runs', '--limit', '500', '--json']), 'member runs'))(),
      (async () => array(await cli(['personas', 'list', '--json']), 'personas list'))(),
    ]);
    teams = listed.map((team, index) => {
      const view = views[index];
      const metric = view.watches?.find(watch => watch.metric);
      const messages = [...(view.messages || [])].sort((a, b) => a.id - b.id);
      const lastInbound = Math.max(0, ...messages.filter(item => item.direction === 'in').map(item => item.id));
      const questions = [
        ...messages.filter(item => item.direction === 'out' && item.kind === 'question' && item.id > lastInbound),
        ...(view.tasks || []).filter(task => task.awaiting_reply && task.waiting_question).map(task => ({ ...task.waiting_question, task: task.title })),
      ];
      const today = work.filter(run => run.team?.id === team.id && run.ended_at && Date.parse(run.ended_at) >= midnight.getTime());
      return { ...team, goal: view.goal, metric: metric ? { name: metric.name, latest: metric.last_output, previous: metric.previous_output } : null,
        members: (view.members || []).map(member => {
          const memberRuns = [...new Map([...recentMemberRuns, ...today].filter(run => run.team?.id === team.id && run.member?.id === member.id)
            .map(run => [run.id, run])).values()]
            .sort((a, b) => Date.parse(a.ended_at || a.started_at) - Date.parse(b.ended_at || b.started_at));
          const dailyMemberRuns = today.filter(run => run.member?.id === member.id);
          const last = memberRuns.at(-1);
          const lastSuccessful = [...memberRuns].reverse().find(run => ['ok', 'issues'].includes(run.status));
          return { id: member.id, name: member.name, role: member.role, lead: member.lead,
            today: member.lead ? [] : dailyMemberRuns.map(run => ({ id: run.id, summary: run.summary, status: run.status, task: run.task?.title ?? null })),
            ...(member.lead ? { last_successful: lastSuccessful ? { summary: String(lastSuccessful.summary || ''), status: lastSuccessful.status } : null,
              latest_failed_at: last && !['ok', 'issues', 'running', 'skipped'].includes(last.status) ? last.ended_at || last.started_at : null } : {}) };
        }),
        questions, proposals: view.proposals || [] };
    });
    personas = available;
    if (mainTeam()?.id !== state.mainTeamId) { state.mainTeamId = mainTeam()?.id; save(); }
    lastRefresh = now();
    emitThreads();
  };
  const route = async (message, reply) => {
    const thread = normalizedThread(message);
    const threadTeam = teams.find(team => teamThread(team) === thread);
    const plan = routeMessage({ message, reply, teams, personas, threadTeam, session: thread?.startsWith('session:') });
    if (plan.error) throw Object.assign(new Error(plan.error), { status: 400 });
    for (const action of plan.actions) {
      try {
        if (action.type === 'team') {
          const result = await cli(['team', 'say', action.team.name, action.text, '--author', humanAuthor(message.author), '--json']);
          const sent = JSON.parse(result);
          if (!Number.isSafeInteger(sent.id)) throw new Error('crewboss team say did not return a message ID.');
          if (!action.crossThread) (state.sent[action.team.id] ||= []).push(sent.id);
          save();
          if (!action.team.paused_at) {
            thinking.set(action.team.id, { id: action.team.id, name: action.team.name, thread: teamThread(action.team), until: now() + 600000 });
            emitPresence();
          }
          if (action.crossThread) room.append({ thread, author: 'Chat', author_kind: 'system', text: `Sent to ${action.team.name}` });
        } else if (action.type === 'run') await cli(['say', String(action.runId), action.text]);
        else {
          state.pending.push({ persona: action.persona, task: action.task, at: now(), requestedBy: action.requestedBy, thread });
          save();
          detached(['agent', action.persona, action.task]);
          room.append({ thread, author: 'Chat', author_kind: 'system', text: `Launched ${action.persona}` });
        }
      } catch (error) {
        room.append({ thread, author: 'Chat', author_kind: 'system', text: `Could not send to ${action.type === 'team' ? action.team.name : action.type === 'run' ? `run #${action.runId}` : action.persona}: ${error.message}` });
      }
    }
  };
  const pollTeams = async () => {
    if (polling) return;
    polling = true;
    try {
      if (!lastRefresh || now() - lastRefresh >= 60000) await refresh();
      expireThinking();
      for (const team of teams) {
        try {
          const first = state.teams[team.id] === undefined;
          const cursor = state.teams[team.id] ?? 0;
          const args = ['team', 'messages', team.id];
          if (!first && cursor > 0) args.push('--after', String(cursor));
          args.push('--limit', first ? '1' : '100', '--json');
          const messages = array(await cli(args), 'team messages');
          if (first) {
            state.teams[team.id] = Math.max(0, ...messages.map(item => Number(item.id) || 0));
            state.sent[team.id] = (state.sent[team.id] || []).filter(id => id > state.teams[team.id]);
            save();
            continue;
          }
          for (const item of messages) {
            if (Number(item.id) <= state.teams[team.id]) continue;
            if (item.direction === 'out') {
              room.append({ thread: teamThread(team), at: item.at, author: team.name, author_kind: 'team', text: String(item.text || ''), kind: item.kind });
              if (thinking.delete(team.id)) emitPresence();
            } else if (item.direction === 'in') {
              const sent = state.sent[team.id] || [];
              if (sent.includes(Number(item.id))) state.sent[team.id] = sent.filter(id => id !== Number(item.id));
              else room.append({ thread: teamThread(team), at: item.at, author: item.author == null ? 'User' : humanAuthor(item.author),
                author_kind: 'human', ...(item.author == null ? { via: 'other' } : {}), text: String(item.text || ''), kind: item.kind });
            }
            state.teams[team.id] = Number(item.id);
            save();
          }
        } catch (error) {
          log(`Chat teams: ${team.name}: ${error.message}`);
        }
      }
    } finally { polling = false; }
  };
  const pollRounds = async () => {
    if (pollingRounds) return;
    pollingRounds = true;
    const polledAt = now();
    try {
      const args = ['task', 'runs'];
      if (lastRoundPoll !== undefined) args.push('--changed-since', new Date(Math.max(0, lastRoundPoll - 5000)).toISOString());
      args.push('--limit', lastRoundPoll === undefined ? '30' : '200', '--json');
      const rounds = array(await cli(args), 'task runs');
      const liveRuns = array(await cli(['runs', 'list', '--status', 'running', '--limit', '500', '--json']), 'running runs');
      const liveIds = new Set(liveRuns.map(item => Number(item.id ?? item.run_id)).filter(Number.isSafeInteger));
      const cutoff = polledAt - 3 * 60 * 60 * 1000;
      let changed = false;
      for (const item of rounds) {
        if (!Number.isSafeInteger(item.id)) continue;
        const thread = item.team?.id ? `team:${item.team.id}` : mainId();
        const author = item.kind === 'team' ? `${item.team?.name || 'General'} round` :
          item.kind === 'member' ? `${item.member?.name || item.name} shift` : String(item.task?.title || item.name || 'Task');
        const key = `round:${item.id}`;
        const previous = room.getByKey(key);
        const startedAt = Date.parse(item.started_at);
        const isRunning = item.status === 'running' && liveIds.has(item.id) && Number.isFinite(startedAt) && startedAt >= cutoff;
        const message = room.append({ key, thread, at: item.started_at, author, author_kind: 'round',
          text: String(item.summary || ''), round: { id: item.id, status: item.status === 'running' && !isRunning ? 'interrupted' : item.status, started_at: item.started_at,
            ended_at: item.ended_at, summary: String(item.summary || ''), actions: Array.isArray(item.actions) ? item.actions.map(String) : [],
            persona: item.task?.persona ?? item.member?.name ?? null, model: item.model ?? null, deep: Boolean(item.deep), role: item.kind, running: isRunning } });
        if (previous !== message) changed = true;
      }
      let reconciled = false;
      for (const [id, run] of Object.entries(state.runs)) {
        if (!run.working) continue;
        const startedAt = Date.parse(run.started);
        const stale = Number.isFinite(startedAt) && startedAt < cutoff;
        const running = liveIds.has(Number(id)) && !stale;
        if (run.running !== running || run.working !== running) {
          run.running = running;
          run.working = running;
          reconciled = true;
        }
      }
      for (const message of runningRounds()) {
        const startedAt = Date.parse(message.round.started_at || message.at);
        const stale = Number.isFinite(startedAt) && startedAt < cutoff;
        const running = liveIds.has(Number(message.round.id)) && !stale;
        if (message.round.running !== running) {
          room.append({ ...message, round: { ...message.round, status: running ? message.round.status : 'interrupted', running } });
          changed = true;
        }
      }
      if (reconciled) save();
      lastRoundPoll = polledAt;
      if (changed || reconciled) emitPresence();
    } finally { pollingRounds = false; }
  };
  const handleEvent = async event => {
    if (!event || !Number.isInteger(event.id) || event.id <= state.eventId) return;
    if (event.direction === 'out' && typeof event.notify === 'string' && !/^(task|team|member):/.test(event.notify))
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
      (event.team?.id ? `team:${event.team.id}` : null) ||
      (notify && !/^(task|team|member):/.test(notify) ? sessionThread(notify) : mainId());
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
    if (migratedLegacyState) {
      for (const team of teams) {
        const messages = array(await cli(['team', 'messages', team.id, '--limit', '1', '--json']), 'team messages');
        state.teams[team.id] = Math.max(0, ...messages.map(item => Number(item.id) || 0));
        state.sent[team.id] = (state.sent[team.id] || []).filter(id => id > state.teams[team.id]);
      }
      save();
    }
    await pollTeams();
    await pollRounds();
    pollTimer = setInterval(() => { pollTeams().catch(error => log(`Chat teams: ${error.message}`)); }, 2000);
    roundTimer = setInterval(() => { pollRounds().catch(error => log(`Chat rounds: ${error.message}`)); }, 5000);
    watchEvents().catch(error => log(`Chat events: ${error.message}`));
  };
  const changeTeam = async (ref, action, author) => {
    const team = typeof ref === 'string' && ref.trim() ? resolveDefaultTeam(teams, ref).team : null;
    if (!team) throw Object.assign(new Error('Team not found.'), { status: 404 });
    JSON.parse(await cli(['team', action, team.id, '--json']));
    await refresh();
    if (action === 'pause' && thinking.delete(team.id)) emitPresence();
    room.append({ thread: teamThread(team), author: 'Chat', author_kind: 'system', text: `${team.name} ${action === 'pause' ? 'paused' : 'resumed'} by ${humanAuthor(author)}` });
    return threads().find(item => item.id === teamThread(team));
  };
  return {
    start, stop() { stopped = true; clearInterval(pollTimer); clearInterval(roundTimer); clearTimeout(backoffTimer); backoffResolve?.(); follower?.kill(); },
    refresh, pollTeams, pollRounds, handleEvent, watchEvents, presence, threads, mainId,
    onPresence(listener) { presenceListeners.add(listener); return () => presenceListeners.delete(listener); },
    onThreads(listener) { threadListeners.add(listener); return () => threadListeners.delete(listener); },
    members() { expireThinking(); return { teams, personas, runs: Object.entries(state.runs).slice(-50).map(([id, run]) => ({ run_id: Number(id), name: `${run.persona} #${id}`, working: Boolean(run.working && run.running !== false), thread: run.thread || mainId() })), ...presence() }; },
    async addTeam(name, goal = '') {
      const team = JSON.parse(await cli(['team', 'add', name, ...(goal ? ['--goal', goal] : []), '--json']));
      await refresh();
      if (!teams.some(item => item.id === team.id)) { teams.push(team); emitThreads(); }
      return threads().find(item => item.id === teamThread(team));
    },
    pauseTeam(ref, author) { return changeTeam(ref, 'pause', author); },
    resumeTeam(ref, author) { return changeTeam(ref, 'resume', author); },
    async decideProposal(teamId, proposalId, action) {
      const team = teams.find(item => item.id === teamId);
      if (!team) throw Object.assign(new Error('Team not found.'), { status: 404 });
      if (!team.proposals.some(item => item.id === proposalId)) throw Object.assign(new Error('Proposal not found in this team.'), { status: 404 });
      await cli(['proposal', action, String(proposalId), '--json']);
      await refresh();
      return threads().find(item => item.id === teamThread(team));
    },
    async postHuman(author, text, thread, replyTo) {
      if (!threads().some(item => item.id === thread)) throw Object.assign(new Error('Thread not found.'), { status: 400 });
      const reply = replyTo ? room.get(replyTo) : undefined;
      if (replyTo && (!reply || normalizedThread(reply) !== thread)) throw Object.assign(new Error('Reply target not found in this thread.'), { status: 400 });
      const plan = routeMessage({ message: { author: humanAuthor(author), author_kind: 'human', text }, reply, teams, personas,
        threadTeam: teams.find(team => teamThread(team) === thread), session: thread.startsWith('session:') });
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
