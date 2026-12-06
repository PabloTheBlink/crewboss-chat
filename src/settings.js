import * as fs from 'node:fs';

export function parseEnv(source) {
  const values = {};
  for (const line of source.split(/\r?\n/)) {
    const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z_0-9]*)\s*=\s*(.*?)\s*$/);
    if (!match) continue;
    let value = match[2];
    if ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    else value = value.replace(/\s+#.*$/, '').trim();
    values[match[1]] = value;
  }
  return values;
}

export function loadSettings({ env = process.env, cwd = process.cwd(), fileSystem = fs } = {}) {
  let local = {};
  try { local = parseEnv(fileSystem.readFileSync(`${cwd}/.env`, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const get = key => env[key] !== undefined ? env[key] : local[key];
  const allowedUsers = [...new Set((get('CHAT_ALLOWED_USERS') || '').split(',').map(value => value.trim()).filter(Boolean))];
  if (!allowedUsers.length) throw new Error('CHAT_ALLOWED_USERS is required (environment or workspace .env).');
  const port = Number(get('CHAT_PORT') || 8790);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('CHAT_PORT must be a port number from 1 to 65535.');
  return {
    port, allowedUsers, team: get('CREWBOSS_TEAM')?.trim() || undefined,
    bin: get('CREWBOSS_BIN') || 'crewboss', config: get('CREWBOSS_CONFIG') || undefined,
    cwd, statePath: `${cwd}/.crewboss/chat/state.json`, roomPath: `${cwd}/.crewboss/chat/room.jsonl`,
  };
}
