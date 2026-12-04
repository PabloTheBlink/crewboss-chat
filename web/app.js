const list = document.querySelector('#messages');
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

const GROUP_WINDOW_MS = 5 * 60 * 1000;
const SVG_NS = 'http://www.w3.org/2000/svg';

const messageMap = new Map();
let me = { login: '', name: '' };
let lastId = 0;
let lastRendered = null;
let replyTo;
let members = { dots: [], personas: [], runs: [] };
let source;
let retry = 1000;
let historyLoaded = false;
let unreadCount = 0;
let activeSuggestionIndex = -1;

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

function render(message) {
  if (messageMap.has(message.id)) return;
  messageMap.set(message.id, message);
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

    if (message.author_kind === 'dot' && message.kind === 'question') {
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
  input.focus();
}

document.querySelector('#cancel-reply').addEventListener('click', () => {
  replyTo = undefined;
  replyBox.hidden = true;
});

newMessagesBtn.addEventListener('click', () => scrollToBottom(true));

list.addEventListener('scroll', () => {
  if (isNearBottom() && !newMessagesBtn.hidden) {
    unreadCount = 0;
    newMessagesBtn.hidden = true;
  }
}, { passive: true });

function resizeInput() {
  input.style.height = 'auto';
  const maxHeight = 124;
  input.style.height = `${Math.min(input.scrollHeight, maxHeight)}px`;
  sendBtn.disabled = !input.value.trim();
}

async function send(text, target = replyTo) {
  const trimmed = text.trim();
  if (!trimmed) return;
  try {
    const message = await json('/api/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, ...(target ? { reply_to: target } : {}) }),
    });
    render(message);
    if (target === replyTo) {
      input.value = '';
      resizeInput();
      replyTo = undefined;
      replyBox.hidden = true;
      suggestions.hidden = true;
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
  const match = /(?:^|\s)@([\w-]*)$/.exec(before);
  suggestions.replaceChildren();
  activeSuggestionIndex = -1;
  if (!match) {
    suggestions.hidden = true;
    return;
  }

  const raw = [
    ...(members.dots || []).map(dot => ({ value: `@${dot.name}`, type: 'dot' })),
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
    ...(value.thinking || []).map(item => `${item.name} is thinking…`),
    ...(value.working || []).map(item => `${item.name} working…`),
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
  source.onmessage = event => render(JSON.parse(event.data));
  source.addEventListener('presence', event => showPresence(JSON.parse(event.data)));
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

resizeInput();

try {
  const [meData, history, available] = await Promise.all([
    json('/api/me'),
    json('/api/messages?after=0&limit=2000'),
    json('/api/members'),
  ]);
  me = meData;
  members = available;
  showPresence(available);
  history.forEach(render);
  historyLoaded = true;
  scrollToBottom(false);
  requestAnimationFrame(() => scrollToBottom(false));
  connect();
  setInterval(async () => {
    try {
      members = await json('/api/members');
      showPresence(members);
    } catch {
      /* SSE reconnects separately */
    }
  }, 60000);
} catch (error) {
  setConnection('error', error.message);
}
