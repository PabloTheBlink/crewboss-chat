import { spawn as nodeSpawn } from 'node:child_process';

export function cliArgs(settings, args) {
  return [...(settings.config ? ['--config', settings.config] : []), ...args];
}

export function runCrewboss(settings, args, spawn = nodeSpawn) {
  return new Promise((resolve, reject) => {
    const child = spawn(settings.bin, cliArgs(settings, args), { cwd: settings.cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.once('error', reject);
    child.once('close', code => code === 0 ? resolve(stdout.trim()) : reject(new Error(stderr.trim() || stdout.trim() || `crewboss exited with code ${code}`)));
  });
}

export function runDetached(settings, args, spawn = nodeSpawn, log = console.error) {
  const child = spawn(settings.bin, cliArgs(settings, args), { cwd: settings.cwd, detached: true, stdio: 'ignore' });
  child.on('error', error => log(`Chat ${args[0]}: ${error.message}`));
  child.unref();
  return child;
}
