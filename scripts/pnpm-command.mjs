import { existsSync } from 'node:fs';
import { basename, delimiter, dirname, join } from 'node:path';

// Quote one argument for cmd.exe. Only used when no JS entry for pnpm can be found.
// Limitation: cmd.exe cannot escape % inside quotes, so arguments containing % (for example
// %VAR%) may still be expanded by the shell.
export function quoteCmdArg(arg) {
  const text = String(arg);
  if (text !== '' && !/[\s"&|<>^%()!]/.test(text)) return text;
  return `"${text.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;
}

function pnpmEntryFromEnv(env) {
  const entry = env.npm_execpath;
  return entry && /^pnpm(?:\.[cm]?js)?$/i.test(basename(entry.replaceAll('\\', '/'))) ? entry : undefined;
}

// On Windows `pnpm` is a `pnpm.cmd` shim, which cannot be spawned without a shell.
// Find the JS entry the shim launches so it can be run with node directly.
function pnpmEntryFromPath(env, exists) {
  for (const dir of (env.PATH ?? env.Path ?? '').split(delimiter).filter(Boolean)) {
    if (!exists(join(dir, 'pnpm.cmd'))) continue;
    for (const entry of [join(dir, 'node_modules', 'pnpm', 'bin', 'pnpm.cjs'), join(dirname(dir), 'node_modules', 'pnpm', 'bin', 'pnpm.cjs')]) {
      if (exists(entry)) return entry;
    }
  }
  return undefined;
}

/**
 * Build the spawnSync arguments for `pnpm <args>`.
 * POSIX: unchanged (`pnpm` on PATH). Win32: run pnpm's JS entry with node (no shell,
 * so paths with spaces stay intact); last resort is pnpm.cmd through a shell with every
 * argument quoted for cmd.exe.
 */
export function pnpmSpawn(args, { platform = process.platform, env = process.env, execPath = process.execPath, exists = existsSync } = {}) {
  if (platform !== 'win32') return { command: 'pnpm', args, options: {} };
  const entry = pnpmEntryFromEnv(env) ?? pnpmEntryFromPath(env, exists);
  if (entry) return { command: execPath, args: [entry, ...args], options: {} };
  return { command: 'pnpm.cmd', args: args.map(quoteCmdArg), options: { shell: true } };
}

export function spawnFailureMessage(error) {
  if (!error) return undefined;
  const hint = error.code === 'ENOENT'
    ? ' Is pnpm installed and on PATH? (npm i -g pnpm, or enable it with corepack.)'
    : '';
  return `Could not run pnpm: ${error.message}.${hint}`;
}
