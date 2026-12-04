import * as fs from 'node:fs';

export function readState(file, fileSystem = fs) {
  try {
    const value = JSON.parse(fileSystem.readFileSync(file, 'utf8'));
    return { mainDotId: value.mainDotId, dots: value.dots || {}, eventId: value.eventId || 0, runs: value.runs || {}, pending: value.pending || [], sent: value.sent || {}, sessions: value.sessions || {} };
  } catch (error) {
    if (error.code === 'ENOENT') return { mainDotId: undefined, dots: {}, eventId: 0, runs: {}, pending: [], sent: {}, sessions: {} };
    throw error;
  }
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
