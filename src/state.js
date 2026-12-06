import * as fs from 'node:fs';

export function readState(file, fileSystem = fs) {
  try {
    const value = JSON.parse(fileSystem.readFileSync(file, 'utf8'));
    return { mainTeamId: value.mainTeamId, teams: value.teams || {}, eventId: value.eventId || 0, runs: value.runs || {}, pending: value.pending || [], sent: value.sent || {}, sessions: value.sessions || {} };
  } catch (error) {
    if (error.code === 'ENOENT') return { mainTeamId: undefined, teams: {}, eventId: 0, runs: {}, pending: [], sent: {}, sessions: {} };
    throw error;
  }
}

export function migrateLegacyState(file, fileSystem = fs) {
  let value;
  try { value = JSON.parse(fileSystem.readFileSync(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
  if (!Object.hasOwn(value, 'mainDotId') && !Object.hasOwn(value, 'dots')) return false;
  const migrated = { ...value, mainTeamId: value.mainDotId, teams: value.dots || {} };
  delete migrated.mainDotId;
  delete migrated.dots;
  for (const item of [...Object.values(migrated.runs || {}), ...(migrated.pending || [])])
    if (typeof item.thread === 'string' && item.thread.startsWith('dot:')) item.thread = `team:${item.thread.slice(4)}`;
  const backup = `${file}.pre-0.4.bak`;
  try { fileSystem.copyFileSync(file, backup, fileSystem.constants?.COPYFILE_EXCL ?? 1); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  const temp = `${file}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
  try {
    fileSystem.writeFileSync(temp, JSON.stringify(migrated, null, 2) + '\n', { mode: 0o600 });
    fileSystem.renameSync(temp, file);
  } finally {
    try { fileSystem.unlinkSync(temp); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  return true;
}

export function writeState(file, state, fileSystem = fs) {
  fileSystem.mkdirSync(file.slice(0, file.lastIndexOf('/')), { recursive: true });
  const temp = `${file}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
  try {
    fileSystem.writeFileSync(temp, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
    fileSystem.renameSync(temp, file);
  } finally {
    try { fileSystem.unlinkSync(temp); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}
