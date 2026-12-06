const list = document.querySelector('#messages');
const threadList = document.querySelector('#threads');
const title = document.querySelector('#thread-title');
const subtitle = document.querySelector('#thread-subtitle');
const sessionNote = document.querySelector('#session-note');
const pausedNote = document.querySelector('#paused-note');
const form = document.querySelector('#composer');
const input = document.querySelector('#text');
const sendBtn = document.querySelector('#send');
const replyBox = document.querySelector('#reply');
const replyLabel = document.querySelector('#reply-label');
const suggestions = document.querySelector('#suggestions');
const connection = document.querySelector('#connection');
const connectionText = document.querySelector('#connection-text');
const presenceBox = document.querySelector('#presence');
const presenceText = document.querySelector('#presence-text');
const newMessagesBtn = document.querySelector('#new-messages');
const newMessagesText = document.querySelector('#new-messages-text');
const roundsToggle = document.querySelector('#show-rounds');
const pauseTeamButton = document.querySelector('#pause-team');
const teamSummary = document.querySelector('#team-summary');

const GROUP_WINDOW_MS = 5 * 60 * 1000;
const SVG_NS = 'http://www.w3.org/2000/svg';

const messageMap = new Map();
const roundRows = new Map();
const seenRoundUpdates = new Set();
let showRounds = true;
let threads = [];
let activeThread = null;
let switchToken = 0;
const unread = new Map();
const readCache = new Map();
function readId(id) { if (readCache.has(id)) return readCache.get(id); try { return Number(localStorage.getItem(`crewboss-chat:read:${me.login}:${id}`)) || 0; } catch { return 0; } }
function markRead(id, value) { if (!id) return; const next = Math.max(readId(id), value || 0); if (next === readId(id) && !unread.get(id)) return; unread.set(id, 0); readCache.set(id, next); try { localStorage.setItem(`crewboss-chat:read:${me.login}:${id}`, String(next)); } catch { /* Storage may be disabled. */ } renderThreads(); }
let me = { login: '', name: '' };
let lastId = 0;
let lastVisibleId = 0;
let lastRendered = null;
let replyTo;
let members = { teams: [], personas: [], runs: [] };
let source;
let retry = 1000;
let historyLoaded = false;
let unreadCount = 0;
let activeSuggestionIndex = -1;
let teamActionPending = null;

async function json(url, options) {
  const response = await fetch(url, options);
  const value = await response.json();
  if (!response.ok) throw new Error(value.error || `HTTP ${response.status}`);
  return value;
}

function setConnection(state, label) {
  connection.dataset.state = state;
  connectionText.textContent = label;
}

function isNearBottom() {
  return list.scrollHeight - list.scrollTop - list.clientHeight < 96;
}

function scrollToBottom(smooth = false) {
  if (smooth && typeof list.scrollTo === 'function') {
    list.scrollTo({ top: list.scrollHeight, behavior: 'smooth' });
  } else {
    list.scrollTop = list.scrollHeight;
  }
  unreadCount = 0;
  newMessagesBtn.hidden = true;
  markRead(activeThread, lastVisibleId);
}

function createReplyIcon() {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 18 18');
  svg.setAttribute('width', '16');
  svg.setAttribute('height', '16');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', 'M7.5 5.25 3.75 9l3.75 3.75M4.25 9h6.25a3.75 3.75 0 0 1 3.75 3.75v.5');
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '1.6');
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  svg.append(path);
  return svg;
}

function formatTime(at) {
  return new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function isGroupedWithPrevious(message) {
  if (!lastRendered) return false;
  if (message.author_kind === 'system' || lastRendered.author_kind === 'system') return false;
  if (message.author !== lastRendered.author || message.author_kind !== lastRendered.author_kind) return false;
  const delta = Math.abs(new Date(message.at).getTime() - new Date(lastRendered.at).getTime());
  return delta <= GROUP_WINDOW_MS;
}

function attachClampToggle(body, footer) {
  body.classList.add('clamped');
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'toggle-more';
  toggle.textContent = 'Show more';
  toggle.setAttribute('aria-expanded', 'false');
  toggle.hidden = true;
  toggle.addEventListener('click', () => {
    const expanded = !body.classList.contains('clamped');
    if (expanded) {
      body.classList.add('clamped');
      toggle.textContent = 'Show more';
      toggle.setAttribute('aria-expanded', 'false');
    } else {
      body.classList.remove('clamped');
      toggle.textContent = 'Show less';
      toggle.setAttribute('aria-expanded', 'true');
    }
  });
  footer.prepend(toggle);

  const checkOverflow = () => {
    if (!body.classList.contains('clamped')) return;
    toggle.hidden = !(body.scrollHeight > body.clientHeight + 2);
  };
  requestAnimationFrame(() => {
    const atBottom = isNearBottom();
    checkOverflow();
    if (atBottom) list.scrollTop = list.scrollHeight;
  });
  return checkOverflow;
}

const clampCheckers = [];

function roundDuration(round) {
  const end = round.status === 'running' ? Date.now() : Date.parse(round.ended_at);
  const minutes = Math.max(0, Math.floor((end - Date.parse(round.started_at)) / 60000));
  return minutes < 1 ? '<1 min' : `${minutes} min`;
}

function renderRound(message) {
  const old = roundRows.get(message.id);
  if (message.round.status === 'skipped') { old?.remove(); roundRows.delete(message.id); return; }
  const expanded = old?.querySelector('details')?.open || false;
  const row = document.createElement('article');
  row.className = 'msg-row round-row';
  row.hidden = !showRounds;
  const card = document.createElement('details');
  card.className = `round-card ${message.round.status}`;
  card.open = expanded;
  const heading = document.createElement('summary');
  const line = document.createElement('span');
  line.className = 'round-line';
  const title = document.createElement('strong');
  title.textContent = message.author;
  const status = document.createElement('span');
  status.className = 'round-status';
  const labels = { running: 'working…', ok: 'ok', issues: 'issues', error: 'error' };
  const symbols = { running: '⟳', ok: '✓', issues: '⚠', error: '✕' };
  const symbol = document.createElement('span');
  symbol.className = 'round-symbol';
  symbol.textContent = symbols[message.round.status] || '•';
  status.textContent = `· ${labels[message.round.status] || message.round.status}`;
  const duration = document.createElement('span');
  duration.className = 'round-duration';
  duration.textContent = `· ${roundDuration(message.round)}`;
  if (message.round.status === 'running') duration.dataset.startedAt = message.round.started_at;
  line.append(symbol, title, status, duration);
  heading.append(line);
  const meta = document.createElement('small');
  meta.className = 'round-meta';
  meta.textContent = [message.round.persona, message.round.model, message.round.deep ? 'deep' : ''].filter(Boolean).join(' · ');
  if (meta.textContent) heading.append(meta);
  if (message.round.status !== 'running' && message.round.summary) {
    const preview = document.createElement('span');
    preview.className = 'round-preview';
    preview.textContent = message.round.summary;
    heading.append(preview);
  }
  card.append(heading);
  if (message.round.summary) {
    const full = document.createElement('p');
    full.className = 'round-full';
    full.textContent = message.round.summary;
    card.append(full);
  }
  if (message.round.actions.length) {
    const actions = document.createElement('ul');
    actions.className = 'round-actions';
    for (const action of message.round.actions) {
      const item = document.createElement('li');
      item.textContent = action;
      actions.append(item);
    }
    card.append(actions);
  }
  row.append(card);
  if (old) old.replaceWith(row);
  else list.append(row);
  roundRows.set(message.id, row);
}

function render(message) {
  if ((message.thread || threads.find(item => item.main)?.id) !== activeThread) return;
  if (messageMap.has(message.id) && message.author_kind !== 'round') return;
  if (message.author_kind === 'round') {
    const old = messageMap.get(message.id);
    messageMap.set(message.id, message);
    lastVisibleId = Math.max(lastVisibleId, message.id);
    lastId = Math.max(lastId, message.id);
    const wasNearBottom = isNearBottom();
    renderRound(message);
    if (!old && message.round.status !== 'skipped') {
      if (wasNearBottom) scrollToBottom(false);
      else if (historyLoaded && showRounds) { unreadCount += 1; newMessagesText.textContent = unreadCount === 1 ? 'New message' : `${unreadCount} new messages`; newMessagesBtn.hidden = false; }
    }
    lastRendered = null;
    return;
  }
  messageMap.set(message.id, message);
  lastVisibleId = Math.max(lastVisibleId, message.id);
  lastId = Math.max(lastId, message.id);

  const wasNearBottom = isNearBottom();
  const isOwn = message.author_kind !== 'system' && Boolean(me.name) && message.author === me.name;
  const grouped = isGroupedWithPrevious(message);

  const row = document.createElement('article');
  if (message.author_kind === 'system') {
    row.className = 'msg-row system';
    const line = document.createElement('div');
    line.className = 'system-line';
    line.textContent = `${message.text} · ${formatTime(message.at)}`;
    row.append(line);
  } else {
    row.className = `msg-row ${isOwn ? 'own' : 'incoming'} ${message.author_kind}${grouped ? ' grouped' : ''}`;

    const col = document.createElement('div');
    col.className = 'bubble-col';

    if (!isOwn && !grouped) {
      const authorLine = document.createElement('div');
      authorLine.className = 'author-line';
      const author = document.createElement('span');
      author.className = 'author';
      author.textContent = message.author;
      authorLine.append(author);
      if (message.via === 'other') {
        const via = document.createElement('span');
        via.className = 'via';
        via.textContent = 'via another channel';
        authorLine.append(via);
      }
      col.append(authorLine);
    }

    const bubble = document.createElement('div');
    bubble.className = 'bubble';

    if (message.reply_to) {
      const target = messageMap.get(message.reply_to);
      const quote = document.createElement('div');
      quote.className = 'quote';
      quote.textContent = target ? `${target.author}: ${target.text.slice(0, 120)}` : `Reply to #${message.reply_to}`;
      bubble.append(quote);
    }

    let bodyText = message.text;
    if (message.kind === 'finished') {
      const nl = message.text.indexOf('\n');
      const statusLine = nl === -1 ? message.text.trim() : message.text.slice(0, nl).trim();
      const rest = nl === -1 ? '' : message.text.slice(nl + 1).replace(/^\n+/, '');
      if (statusLine) {
        const statusMeta = document.createElement('div');
        statusMeta.className = 'status-meta';
        statusMeta.textContent = statusLine;
        bubble.append(statusMeta);
      }
      bodyText = rest;
    }

    let bodyEl = null;
    if (bodyText) {
      bodyEl = document.createElement('p');
      bodyEl.className = 'body';
      bodyEl.textContent = bodyText;
      bubble.append(bodyEl);
    }

    if (message.author_kind === 'team' && message.kind === 'question') {
      const choices = document.createElement('div');
      choices.className = 'choices';
      for (const word of ['Yes', 'No']) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = word;
        button.addEventListener('click', () => send(word, message.id));
        choices.append(button);
      }
      bubble.append(choices);
    }

    const footer = document.createElement('div');
    footer.className = 'bubble-footer';
    if (message.via === 'other' && (isOwn || grouped)) {
      const via = document.createElement('span');
      via.className = 'via';
      via.textContent = 'via another channel';
      footer.append(via);
    }
    const time = document.createElement('time');
    time.dateTime = message.at;
    time.textContent = formatTime(message.at);
    footer.append(time);
    if (bodyEl) {
      clampCheckers.push(attachClampToggle(bodyEl, footer));
    }
    bubble.append(footer);

    col.append(bubble);

    const replyBtn = document.createElement('button');
    replyBtn.type = 'button';
    replyBtn.className = 'reply-btn';
    replyBtn.setAttribute('aria-label', `Reply to ${message.author}`);
    replyBtn.title = 'Reply';
    replyBtn.append(createReplyIcon());
    replyBtn.addEventListener('click', () => selectReply(message));
    replyBtn.hidden = threads.find(item => item.id === activeThread)?.kind === 'session' && message.author_kind !== 'agent';

    if (isOwn) {
      row.append(replyBtn, col);
    } else {
      row.append(col, replyBtn);
    }
  }

  lastRendered = message;
  list.append(row);
  if (list.children.length > 2000) list.firstElementChild.remove();

  if (wasNearBottom || isOwn) {
    scrollToBottom(false);
    markRead(activeThread, message.id);
  } else if (historyLoaded) {
    unreadCount += 1;
    newMessagesText.textContent = unreadCount === 1 ? 'New message' : `${unreadCount} new messages`;
    newMessagesBtn.hidden = false;
  }
}

function selectReply(message) {
  replyTo = message.id;
  replyLabel.textContent = `Replying to ${message.author}: ${message.text.slice(0, 100)}`;
  replyBox.hidden = false;
  updateComposer();
  input.focus();
}

document.querySelector('#cancel-reply').addEventListener('click', () => {
  replyTo = undefined;
  replyBox.hidden = true;
  updateComposer();
});

newMessagesBtn.addEventListener('click', () => scrollToBottom(true));

list.addEventListener('scroll', () => {
  if (isNearBottom() && !newMessagesBtn.hidden) {
    unreadCount = 0;
    newMessagesBtn.hidden = true;
    markRead(activeThread, lastVisibleId);
  }
}, { passive: true });

function resizeInput() {
  input.style.height = 'auto';
  const maxHeight = 124;
  input.style.height = `${Math.min(input.scrollHeight, maxHeight)}px`;
  sendBtn.disabled = input.disabled || !input.value.trim();
}

async function send(text, target = replyTo) {
  const trimmed = text.trim();
  if (!trimmed) return;
  try {
    const message = await json('/api/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ thread: activeThread, text, ...(target ? { reply_to: target } : {}) }),
    });
    lastId = Math.max(lastId, message.id);
    render(message);
    if (target === replyTo) {
      input.value = '';
      resizeInput();
      replyTo = undefined;
      replyBox.hidden = true;
      suggestions.hidden = true;
      updateComposer();
    }
  } catch (error) {
    setConnection('error', error.message);
  }
}

form.addEventListener('submit', event => {
  event.preventDefault();
  if (input.value.trim()) send(input.value);
});

const finePointerQuery = window.matchMedia('(pointer: fine)');

input.addEventListener('keydown', event => {
  if (!suggestions.hidden) {
    const items = [...suggestions.querySelectorAll('button')];
    if (event.key === 'ArrowDown' && items.length) {
      event.preventDefault();
      activeSuggestionIndex = (activeSuggestionIndex + 1) % items.length;
      updateActiveSuggestion(items);
      return;
    }
    if (event.key === 'ArrowUp' && items.length) {
      event.preventDefault();
      activeSuggestionIndex = (activeSuggestionIndex - 1 + items.length) % items.length;
      updateActiveSuggestion(items);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      suggestions.hidden = true;
      return;
    }
    if ((event.key === 'Enter' || event.key === 'Tab') && activeSuggestionIndex >= 0 && items[activeSuggestionIndex]) {
      event.preventDefault();
      items[activeSuggestionIndex].click();
      return;
    }
  }

  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && finePointerQuery.matches) {
    event.preventDefault();
    if (input.value.trim()) send(input.value);
  }
});

function updateActiveSuggestion(items) {
  items.forEach((btn, idx) => {
    const active = idx === activeSuggestionIndex;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
    if (active) btn.scrollIntoView({ block: 'nearest' });
  });
}

function autocomplete() {
  const before = input.value.slice(0, input.selectionStart);
  const match = /(?:^|\s)@([\p{L}\p{N}_ -]*)$/u.exec(before);
  suggestions.replaceChildren();
  activeSuggestionIndex = -1;
  if (!match) {
    suggestions.hidden = true;
    return;
  }

  const raw = [
    ...(members.teams || []).map(team => ({ value: `@${team.name}`, type: 'team' })),
    ...(members.personas || []).map(persona => ({ value: `@${persona.name}`, type: 'agent' })),
    ...(members.runs || []).map(run => ({ value: `@${run.name.replace(' #', '#')}`, type: 'run' })),
  ];
  const seen = new Set();
  const needle = `@${match[1].toLowerCase()}`;
  const options = raw.filter(item => {
    const key = item.value.toLowerCase();
    if (seen.has(key) || !key.startsWith(needle)) return false;
    seen.add(key);
    return true;
  }).slice(0, 8);

  for (const option of options) {
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('role', 'option');
    button.setAttribute('aria-selected', 'false');

    const nameSpan = document.createElement('span');
    nameSpan.className = 'suggestion-name';
    nameSpan.textContent = option.value;

    const typeSpan = document.createElement('span');
    typeSpan.className = `suggestion-type ${option.type}`;
    typeSpan.textContent = option.type;

    button.append(nameSpan, typeSpan);
    button.addEventListener('click', () => {
      const start = before.length - match[1].length - 1;
      const cursor = start + option.value.length + 1;
      input.value = input.value.slice(0, start) + option.value + ' ' + input.value.slice(input.selectionStart);
      input.setSelectionRange(cursor, cursor);
      input.focus();
      suggestions.hidden = true;
      resizeInput();
    });
    suggestions.append(button);
  }
  suggestions.hidden = options.length === 0;
}

input.addEventListener('input', () => {
  resizeInput();
  autocomplete();
});

function showPresence(value) {
  const names = [
    ...(value.thinking || []).filter(item => item.thread === activeThread).map(item => `${item.name} is thinking…`),
    ...(value.working || []).filter(item => item.thread === activeThread).map(item => `${item.name} working…`),
  ];
  if (names.length === 0) {
    presenceText.textContent = '';
    presenceBox.hidden = true;
  } else {
    presenceText.textContent = names.join(' · ');
    presenceBox.hidden = false;
  }
}

function connect() {
  setConnection('connecting', 'Connecting');
  source = new EventSource(`/api/stream?after=${lastId}`);
  source.onopen = () => {
    retry = 1000;
    setConnection('connected', 'Connected');
  };
  source.onmessage = event => {
    const message = JSON.parse(event.data);
    const roundSeen = message.key && seenRoundUpdates.has(message.key);
    if (message.key) seenRoundUpdates.add(message.key);
    lastId = Math.max(lastId, message.id);
    const thread = message.thread || threads.find(item => item.main)?.id;
    if (thread === activeThread) render(message);
    else if (!roundSeen && message.round?.status !== 'skipped' && (showRounds || message.author_kind !== 'round') && message.id > readId(thread)) {
      unread.set(thread, (unread.get(thread) || 0) + 1); renderThreads();
    }
  };
  source.addEventListener('presence', event => showPresence(JSON.parse(event.data)));
  source.addEventListener('threads', event => { threads = JSON.parse(event.data); renderThreads(); updateHeader(); });
  source.onerror = () => {
    source.close();
    setConnection('connecting', 'Reconnecting');
    const wait = retry;
    retry = Math.min(retry * 2, 30000);
    setTimeout(connect, wait);
  };
}

// Keep layout synced with on-screen keyboard via visualViewport
if (window.visualViewport) {
  const syncViewport = () => {
    const wasBottom = isNearBottom();
    document.documentElement.style.setProperty('--vvh', `${window.visualViewport.height}px`);
    document.documentElement.style.setProperty('--vvt', `${window.visualViewport.offsetTop}px`);
    if (wasBottom) {
      requestAnimationFrame(() => { list.scrollTop = list.scrollHeight; });
    }
  };
  window.visualViewport.addEventListener('resize', syncViewport);
  window.visualViewport.addEventListener('scroll', syncViewport);
  syncViewport();
}

input.addEventListener('focus', () => window.scrollTo(0, 0));
input.addEventListener('blur', () => window.scrollTo(0, 0));

window.addEventListener('resize', () => {
  window.scrollTo(0, 0);
  for (const check of clampCheckers) check();
});

function formatListTime(at) {
  if (!at) return '';
  const date = new Date(at);
  return date.toDateString() === new Date().toDateString() ? formatTime(at) : date.toLocaleDateString([], { month: 'short', day: 'numeric' });
}
function renderThreads() {
  threadList.replaceChildren();
  for (const thread of threads) {
    const button = document.createElement('button');
    button.type = 'button'; button.className = `thread-item ${thread.kind}${thread.id === activeThread ? ' active' : ''}`;
    const avatar = document.createElement('span'); avatar.className = 'thread-avatar'; avatar.textContent = thread.title.slice(0, 1);
    const copy = document.createElement('span'); copy.className = 'thread-copy';
    const nameRow = document.createElement('span'); nameRow.className = 'thread-name-row';
    const name = document.createElement('strong'); name.textContent = thread.title;
    nameRow.append(name);
    if (thread.kind === 'team' && thread.paused) {
      const paused = document.createElement('span'); paused.className = 'thread-paused'; paused.textContent = 'Paused';
      nameRow.append(paused);
    }
    const preview = document.createElement('span'); preview.className = 'thread-preview';
    const previewText = thread.status || thread.last_message?.text || 'No messages yet';
    preview.textContent = thread.main ? `${thread.subtitle} · ${previewText}` : previewText;
    copy.append(nameRow, preview);
    if (thread.thinking || thread.working_runs) {
      const activity = document.createElement('span'); activity.className = 'thread-activity';
      activity.textContent = [thread.thinking ? 'thinking…' : '', thread.working_runs ? `${thread.working_runs} working` : ''].filter(Boolean).join(' · ');
      copy.append(activity);
    }
    const trailing = document.createElement('span'); trailing.className = 'thread-trailing';
    const time = document.createElement('time'); time.textContent = formatListTime(thread.last_message?.at || thread.status_at);
    trailing.append(time);
    const count = unread.get(thread.id) || (thread.last_message?.id > readId(thread.id) ? 1 : 0);
    if (count && thread.id !== activeThread) {
      const badge = document.createElement('span'); badge.className = 'unread-badge'; badge.textContent = count > 99 ? '99+' : String(count);
      trailing.append(badge);
    }
    button.append(avatar, copy, trailing);
    button.addEventListener('click', () => { location.hash = `#/t/${encodeURIComponent(thread.id)}`; });
    threadList.append(button);
  }
}
function updateComposer() {
  const selected = threads.find(item => item.id === activeThread);
  const locked = !selected || (selected.kind === 'session' && !replyTo);
  input.disabled = locked;
  input.placeholder = selected?.kind === 'session' && !replyTo ? 'Reply to an agent to answer' : 'Message… Use @ to mention';
  sessionNote.hidden = selected?.kind !== 'session';
  pausedNote.hidden = selected?.kind !== 'team' || !selected.paused;
  resizeInput();
}
function updateHeader() {
  const selected = threads.find(item => item.id === activeThread);
  title.textContent = selected?.title || 'Select a thread';
  subtitle.textContent = selected?.main ? [selected.subtitle, selected.status].filter(Boolean).join(' · ') : selected?.status || selected?.subtitle || '';
  subtitle.classList.toggle('paused', selected?.kind === 'team' && selected.paused);
  roundsToggle.hidden = !selected || selected.kind !== 'team';
  pauseTeamButton.hidden = !selected || selected.kind !== 'team';
  if (selected?.kind === 'team') {
    const paused = selected.paused;
    const name = selected.main ? selected.subtitle : selected.title;
    pauseTeamButton.textContent = paused ? 'Resume' : 'Pause';
    pauseTeamButton.setAttribute('aria-label', `${paused ? 'Resume' : 'Pause'} ${name}`);
    pauseTeamButton.disabled = Boolean(teamActionPending);
  }
  renderTeamSummary(selected);
  updateComposer();
}
function renderTeamSummary(thread) {
  teamSummary.replaceChildren();
  teamSummary.hidden = thread?.kind !== 'team';
  if (teamSummary.hidden) return;
  const data = thread.header || {};
  const line = (label, value) => {
    const row = document.createElement('p');
    const strong = document.createElement('strong'); strong.textContent = `${label}: `;
    row.append(strong, document.createTextNode(value));
    teamSummary.append(row);
  };
  line('Goal', data.goal || 'No goal set');
  if (data.metric) line(data.metric.name || 'Metric', `${data.metric.latest ?? 'No value yet'} · previous ${data.metric.previous ?? 'none'}`);
  else line('Metric', 'None');
  for (const member of data.members || []) {
    const work = (member.today || []).map(run => run.summary || run.task || run.status).filter(Boolean).join('; ');
    line(`${member.name}${member.lead ? ' (lead)' : ''}${member.role ? ` · ${member.role}` : ''}`, work || 'No completed work today');
  }
  for (const question of data.questions || []) line('Question', `${question.task ? `${question.task}: ` : ''}${question.text}`);
  for (const proposal of data.proposals || []) {
    const row = document.createElement('p');
    const label = document.createElement('strong'); label.textContent = `Role proposal #${proposal.id} · ${proposal.member_name || proposal.member_id}: `;
    row.append(label, document.createTextNode(proposal.text.slice(0, 160)));
    for (const action of ['approve', 'reject']) {
      const button = document.createElement('button');
      button.type = 'button'; button.textContent = action === 'approve' ? 'Approve' : 'Reject';
      button.addEventListener('click', async () => {
        button.disabled = true;
        try {
          const updated = await json(`/api/teams/${encodeURIComponent(thread.id.slice(5))}/proposals/${proposal.id}/${action}`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
          });
          threads = threads.map(item => item.id === updated.id ? updated : item);
          renderThreads(); updateHeader();
        } catch (error) { setConnection('error', error.message); button.disabled = false; }
      });
      row.append(button);
    }
    teamSummary.append(row);
  }
}
pauseTeamButton.addEventListener('click', async () => {
  const selected = threads.find(item => item.id === activeThread);
  if (selected?.kind !== 'team' || teamActionPending) return;
  const action = selected.paused ? 'resume' : 'pause';
  teamActionPending = selected.id;
  updateHeader();
  try {
    const id = selected.id.slice(5);
    const updated = await json(`/api/teams/${encodeURIComponent(id)}/${action}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    });
    threads = threads.map(item => item.id === updated.id ? updated : item);
    renderThreads();
  } catch (error) { setConnection('error', error.message); }
  finally { teamActionPending = null; updateHeader(); }
});
async function openFromHash() {
  const match = /^#\/t\/(.+)$/.exec(location.hash);
  let id;
  try { id = match ? decodeURIComponent(match[1]) : null; } catch { id = null; }
  if (!id && matchMedia('(min-width: 900px)').matches) id = threads.find(item => item.main)?.id;
  if (id && !threads.some(item => item.id === id)) id = null;
  if (id === activeThread) return;
  activeThread = id;
  document.body.classList.toggle('thread-open', Boolean(id));
  messageMap.clear(); roundRows.clear(); list.replaceChildren(); clampCheckers.length = 0; lastRendered = null; lastVisibleId = 0; historyLoaded = false;
  replyTo = undefined; replyBox.hidden = true; suggestions.hidden = true; unreadCount = 0;
  updateHeader(); renderThreads();
  if (!id) return;
  const token = ++switchToken;
  try {
    const history = await json(`/api/messages?thread=${encodeURIComponent(id)}&after=0&limit=2000`);
    if (token !== switchToken || activeThread !== id) return;
    history.forEach(render); historyLoaded = true;
    scrollToBottom(false); requestAnimationFrame(() => scrollToBottom(false));
    markRead(id, history.at(-1)?.id || threads.find(item => item.id === id)?.last_message?.id || 0);
    showPresence(members);
  } catch (error) { setConnection('error', error.message); }
}
window.addEventListener('hashchange', openFromHash);
document.querySelector('#back').addEventListener('click', () => { history.replaceState(null, '', location.pathname + location.search); openFromHash(); });
const sheet = document.querySelector('#team-sheet');
document.querySelector('#add-team').addEventListener('click', () => { sheet.hidden = false; document.querySelector('#team-name').focus(); });
document.querySelector('#cancel-team').addEventListener('click', () => { sheet.hidden = true; });
sheet.addEventListener('click', event => { if (event.target === sheet) sheet.hidden = true; });
document.querySelector('#team-form').addEventListener('submit', async event => {
  event.preventDefault();
  const name = document.querySelector('#team-name').value.trim();
  const goal = document.querySelector('#team-goal').value.trim();
  try {
    const thread = await json('/api/teams', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, goal }) });
    sheet.hidden = true; document.querySelector('#team-name').value = ''; document.querySelector('#team-goal').value = '';
    if (!threads.some(item => item.id === thread.id)) threads.push(thread); renderThreads(); location.hash = `#/t/${encodeURIComponent(thread.id)}`;
  } catch (error) { document.querySelector('#team-error').textContent = error.message; }
});
resizeInput();

roundsToggle.addEventListener('click', () => {
  showRounds = !showRounds;
  roundsToggle.setAttribute('aria-pressed', String(showRounds));
  for (const row of roundRows.values()) row.hidden = !showRounds;
  try { localStorage.setItem(`crewboss-chat:rounds:${me.login}`, String(showRounds)); } catch { /* Storage may be disabled. */ }
});
setInterval(() => {
  for (const duration of list.querySelectorAll('.round-duration[data-started-at]'))
    duration.textContent = `· ${roundDuration({ status: 'running', started_at: duration.dataset.startedAt })}`;
}, 30000);

try {
  const [meData, available, initialThreads] = await Promise.all([
    json('/api/me'), json('/api/members'), json('/api/threads'),
  ]);
  me = meData; members = available; threads = initialThreads;
  try { showRounds = localStorage.getItem(`crewboss-chat:rounds:${me.login}`) !== 'false'; } catch { showRounds = true; }
  roundsToggle.setAttribute('aria-pressed', String(showRounds));
  renderThreads(); await openFromHash(); showPresence(available);
  lastId = 0; // Replay all retained messages so other threads cannot miss activity during initial loading.
  connect();
  setInterval(async () => {
    try { members = await json('/api/members'); showPresence(members); } catch { /* SSE reconnects separately */ }
  }, 60000);
} catch (error) { setConnection('error', error.message); }
