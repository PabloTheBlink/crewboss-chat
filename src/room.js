import * as fs from 'node:fs';

export function createRoom(file, { fileSystem = fs, now = () => new Date().toISOString() } = {}) {
  let messages = [];
  let nextId = 1;
  try {
    for (const line of fileSystem.readFileSync(file, 'utf8').split('\n')) {
      if (!line) continue;
      const message = JSON.parse(line);
      messages.push(message);
      nextId = Math.max(nextId, Number(message.id) + 1);
      if (messages.length > 2000) messages.shift();
    }
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const listeners = new Set();
  return {
    append(value) {
      const message = { id: nextId++, at: now(), ...value };
      fileSystem.mkdirSync(file.slice(0, file.lastIndexOf('/')), { recursive: true });
      fileSystem.appendFileSync(file, JSON.stringify(message) + '\n', { mode: 0o600 });
      messages.push(message);
      if (messages.length > 2000) messages.shift();
      for (const listener of listeners) listener(message);
      return message;
    },
    after(id = 0, limit = 100, thread, general) { return messages.filter(message => message.id > id && (!thread || (message.thread || general) === thread)).slice(0, limit); },
    all() { return [...messages]; },
    get(id) { return messages.find(message => message.id === id); },
    latest() { return messages.at(-1)?.id || 0; },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
  };
}
