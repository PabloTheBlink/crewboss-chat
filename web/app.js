const list = document.querySelector('#messages');
const form = document.querySelector('#composer');
const input = document.querySelector('#text');
const replyBox = document.querySelector('#reply');
const replyLabel = document.querySelector('#reply-label');
const suggestions = document.querySelector('#suggestions');
const connection = document.querySelector('#connection');
const messageMap = new Map();
let lastId = 0, replyTo, members = { dots: [], personas: [], runs: [] }, source, retry = 1000;

async function json(url, options) {
  const response = await fetch(url, options);
  const value = await response.json();
  if (!response.ok) throw new Error(value.error || `HTTP ${response.status}`);
  return value;
}

function render(message) {
  if (messageMap.has(message.id)) return;
  messageMap.set(message.id, message);
  lastId = Math.max(lastId, message.id);
  const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 120;
  const item = document.createElement('article');
  item.className = `message ${message.author_kind}`;
  const meta = document.createElement('div'); meta.className = 'meta';
  const author = document.createElement('span'); author.className = 'author'; author.textContent = message.author;
  const time = document.createElement('time'); time.textContent = new Date(message.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const authorGroup = document.createElement('span'); authorGroup.append(author);
  if (message.via === 'other') {
    const via = document.createElement('span'); via.className = 'via'; via.textContent = 'via another channel';
    authorGroup.append(via);
  }
  meta.append(authorGroup, time); item.append(meta);
  if (message.reply_to) {
    const target = messageMap.get(message.reply_to);
    const quote = document.createElement('div'); quote.className = 'quote';
    quote.textContent = target ? `${target.author}: ${target.text.slice(0, 120)}` : `Reply to #${message.reply_to}`;
    item.append(quote);
  }
  const body = document.createElement('p'); body.className = 'body'; body.textContent = message.text;
  item.append(body);
  if (message.author_kind === 'dot' && message.kind === 'question') {
    const choices = document.createElement('div'); choices.className = 'choices';
    for (const word of ['Yes', 'No']) {
      const button = document.createElement('button'); button.type = 'button'; button.textContent = word;
      button.addEventListener('click', event => { event.stopPropagation(); send(word, message.id); });
      choices.append(button);
    }
    item.append(choices);
  }
  item.addEventListener('click', () => selectReply(message));
  list.append(item);
  if (list.children.length > 2000) list.firstElementChild.remove();
  if (nearBottom) list.scrollTop = list.scrollHeight;
}

function selectReply(message) {
  replyTo = message.id;
  replyLabel.textContent = `Replying to ${message.author}: ${message.text.slice(0, 100)}`;
  replyBox.hidden = false;
  input.focus();
}

document.querySelector('#cancel-reply').addEventListener('click', () => { replyTo = undefined; replyBox.hidden = true; });

async function send(text, target = replyTo) {
  try {
    const message = await json('/api/messages', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, ...(target ? { reply_to: target } : {}) }) });
    render(message);
    input.value = '';
    replyTo = undefined; replyBox.hidden = true; suggestions.hidden = true;
  } catch (error) { connection.textContent = error.message; }
}

form.addEventListener('submit', event => { event.preventDefault(); if (input.value.trim()) send(input.value); });
input.addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); if (input.value.trim()) send(input.value); }
});

function autocomplete() {
  const before = input.value.slice(0, input.selectionStart);
  const match = /(?:^|\s)@([\w-]*)$/.exec(before);
  suggestions.replaceChildren();
  if (!match) { suggestions.hidden = true; return; }
  const options = [
    ...members.dots.map(dot => `@${dot.name}`),
    ...members.personas.map(persona => `@${persona.name}`),
    ...members.runs.map(run => `@${run.name.replace(' #', '#')}`),
  ].filter((value, index, all) => all.indexOf(value) === index && value.toLowerCase().startsWith(`@${match[1].toLowerCase()}`)).slice(0, 8);
  for (const value of options) {
    const button = document.createElement('button'); button.type = 'button'; button.role = 'option'; button.textContent = value;
    button.addEventListener('click', () => {
      const start = before.length - match[1].length - 1;
      input.value = input.value.slice(0, start) + value + ' ' + input.value.slice(input.selectionStart);
      input.focus(); suggestions.hidden = true;
    });
    suggestions.append(button);
  }
  suggestions.hidden = options.length === 0;
}
input.addEventListener('input', autocomplete);

function showPresence(value) {
  const names = [...(value.thinking || []).map(item => `${item.name} is thinking…`), ...(value.working || []).map(item => `${item.name} working…`)];
  document.querySelector('#presence').textContent = names.join(' · ');
}

function connect() {
  connection.textContent = 'Connecting';
  source = new EventSource(`/api/stream?after=${lastId}`);
  source.onopen = () => { retry = 1000; connection.textContent = 'Connected'; };
  source.onmessage = event => render(JSON.parse(event.data));
  source.addEventListener('presence', event => showPresence(JSON.parse(event.data)));
  source.onerror = () => {
    source.close(); connection.textContent = 'Reconnecting';
    const wait = retry; retry = Math.min(retry * 2, 30000);
    setTimeout(connect, wait);
  };
}

try {
  const [me, history, available] = await Promise.all([json('/api/me'), json('/api/messages?after=0&limit=2000'), json('/api/members')]);
  document.querySelector('#identity').textContent = me.name;
  members = available; showPresence(available);
  history.forEach(render);
  list.scrollTop = list.scrollHeight;
  connect();
  setInterval(async () => { try { members = await json('/api/members'); showPresence(members); } catch { /* SSE reconnects separately */ } }, 60000);
} catch (error) { connection.textContent = error.message; }
