import { describe, expect, it } from 'vitest';
import { pnpmSpawn, quoteCmdArg, spawnFailureMessage } from './pnpm-command.mjs';

const none = () => false;
describe('pnpmSpawn', () => {
  it('keeps the plain pnpm command on posix', () => {
    for (const platform of ['linux', 'darwin']) {
      expect(pnpmSpawn(['test:e2e', '--', '/tmp/a b'], { platform, env: {}, exists: none })).toEqual({ command: 'pnpm', args: ['test:e2e', '--', '/tmp/a b'], options: {} });
    }
  });
  it('runs pnpm\'s JS entry with node on win32 when launched by pnpm', () => {
    const env = { npm_execpath: 'C:\\pnpm\\bin\\pnpm.cjs' };
    expect(pnpmSpawn(['x', 'C:\\a b\\c'], { platform: 'win32', env, execPath: 'node.exe', exists: none }))
      .toEqual({ command: 'node.exe', args: ['C:\\pnpm\\bin\\pnpm.cjs', 'x', 'C:\\a b\\c'], options: {} });
  });
  it('ignores npm_execpath when it points at npm and resolves the pnpm.cmd shim from PATH', () => {
    const dir = 'C:\\npmbin';
    const sep = process.platform === 'win32' ? ';' : ':';
    const env = { npm_execpath: 'C:\\node\\npm-cli.js', PATH: ['C:\\other', dir].join(sep) };
    const exists = (p: string) => /pnpm\.cmd$|pnpm\.cjs$/.test(p);
    const out = pnpmSpawn(['x'], { platform: 'win32', env, execPath: 'node.exe', exists });
    expect(out.command).toBe('node.exe');
    expect(out.options).toEqual({});
    expect(out.args[0]).toMatch(/pnpm[\\/]bin[\\/]pnpm\.cjs$/);
  });
  it('falls back to a quoted shell command when no JS entry is found', () => {
    const out = pnpmSpawn(['test:e2e', '--', 'C:\\Program Files\\x y', 'say "hi"'], { platform: 'win32', env: {}, exists: none });
    expect(out.command).toBe('pnpm.cmd');
    expect(out.options).toEqual({ shell: true });
    expect(out.args).toEqual(['test:e2e', '--', '"C:\\Program Files\\x y"', '"say \\"hi\\""']);
  });
});
describe('quoteCmdArg', () => {
  it('leaves safe values alone and quotes spaces, empties and trailing backslashes', () => {
    expect(quoteCmdArg('abc')).toBe('abc');
    expect(quoteCmdArg('')).toBe('""');
    expect(quoteCmdArg('a b')).toBe('"a b"');
    expect(quoteCmdArg('a b\\')).toBe('"a b\\\\"');
  });
});
describe('spawnFailureMessage', () => {
  it('is silent without an error and hints on ENOENT', () => {
    expect(spawnFailureMessage(undefined)).toBeUndefined();
    expect(spawnFailureMessage(Object.assign(Error('spawn pnpm ENOENT'), { code: 'ENOENT' }))).toContain('PATH');
    expect(spawnFailureMessage(Error('boom'))).toBe('Could not run pnpm: boom.');
  });
});
