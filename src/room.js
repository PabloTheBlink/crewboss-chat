import * as fs from 'node:fs';

export function createRoom(file, { fileSystem = fs, now = () => new Date().toISOString() } = {}) {
  let messages = [];
  let nextId = 1;
  const retain = message => {
    const index = message.key ? messages.findIndex(item => item.key === message.key) : -1;
    if (index >= 0) messages[index] = message;
    else messages.push(message);
    if (messages.length > 2000) messages.shift();
  };
  try {
    for (const line of fileSystem.readFileSync(file, 'utf8').split('\n')) {
      if (!line) continue;
      const message = JSON.parse(line);
      retain(message);
      nextId = Math.max(nextId, Number(message.id) + 1);
    }
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const listeners = new Set();
  return {
    append(value) {
      const previous = value.key ? messages.find(item => item.key === value.key) : undefined;
      const message = { id: previous?.id ?? nextId++, at: previous?.at ?? now(), ...value };
      if (previous && JSON.stringify(message) === JSON.stringify(previous)) return previous;
      fileSystem.mkdirSync(file.slice(0, file.lastIndexOf('/')), { recursive: true });
      fileSystem.appendFileSync(file, JSON.stringify(message) + '\n', { mode: 0o600 });
      retain(message);
      for (const listener of listeners) listener(message);
      return message;
    },
    after(id = 0, limit = 100, thread, general) { return messages.filter(message => message.id > id && (!thread || (message.thread || general) === thread)).slice(0, limit); },
    all() { return [...messages]; },
    get(id) { return messages.find(message => message.id === id); },
    getByKey(key) { return messages.find(message => message.key === key); },
    latest() { return messages.at(-1)?.id || 0; },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
  };
}
