import { describe, expect, it } from 'vitest';
import { isDxProject, scanFilesRecursive, scanFilesRecursiveSteps, runProjectScanAsync, listFilesRecursive, parsePackageDirectories, resolveUnderRoot, fingerprint } from '../lib/dx-project.js';
import { shouldContributeConstitution } from '../lib/constitution.js';
import { join } from 'node:path';
import { keyed, nativePath, posixKey } from './test/posix-paths.js';

const PROJ = nativePath('/proj');
const P = nativePath('/p');

describe('DX project gating', () => {
  it('detects sfdx-project.json and package directories', () => {
    expect(isDxProject(PROJ, (path) => posixKey(path) === '/proj/sfdx-project.json')).toBe(true);
    expect(isDxProject(PROJ, () => false)).toBe(false);
    expect(isDxProject('', () => true)).toBe(false);
    expect(parsePackageDirectories('{"packageDirectories":[{"path":"app"}]}')).toEqual(['app']);
    expect(parsePackageDirectories('{"packageDirectories":[{}]}')).toEqual(['force-app']);
    expect(parsePackageDirectories('nope')).toEqual(['force-app']);
  });

  it('confines candidate paths to the project root', () => {
    const realpath = (path: string) => nativePath(path);
    expect(resolveUnderRoot(PROJ, 'force-app/main', realpath)).toBe(join(PROJ, 'force-app', 'main'));
    expect(resolveUnderRoot(PROJ, '/etc/passwd', realpath)).toBeNull();
    expect(resolveUnderRoot(PROJ, '../secrets', realpath)).toBeNull();
    expect(resolveUnderRoot(PROJ, 'force-app\0x', realpath)).toBeNull();
    expect(resolveUnderRoot('', 'force-app', realpath)).toBeNull();
    expect(resolveUnderRoot(PROJ, join(PROJ, 'force-app'), realpath)).toBe(join(PROJ, 'force-app'));
  });

  it('contributes constitution only when an org or DX project is present', () => {
    expect(shouldContributeConstitution({ defaultOrg: '', dxProject: false })).toBe(false);
    expect(shouldContributeConstitution({ defaultOrg: 'dev', dxProject: false })).toBe(true);
    expect(shouldContributeConstitution({ defaultOrg: '', dxProject: true })).toBe(true);
    expect(fingerprint('abc')).toHaveLength(12);
    expect(
      listFilesRecursive(PROJ, {
        stat: keyed((path) => (path === '/proj' || path === '/proj/force-app' ? 'dir' : path.endsWith('.cls') ? 'file' : 'missing')),
        readdir: keyed((path) => (path === '/proj' ? ['force-app', 'node_modules'] : path === '/proj/force-app' ? ['A.cls'] : [])),
        realpath: (path) => nativePath(path)
      })
    ).toEqual([join(PROJ, 'force-app', 'A.cls')]);
  });
});


describe('bounded project discovery', () => {
  it('cooperatively scans the same bounded paths and yields after at most 32 entries', async () => {
    let examined = 0, previous = 0;
    const batches: number[] = [];
    const deps = { realpath: (p: string) => p, stat: () => { examined++; return 'file' as const; }, readdir: () => Array.from({ length: 130 }, (_, i) => `f${i}`) };
    const actual = await runProjectScanAsync(scanFilesRecursiveSteps(P, deps, 100), async () => {
      batches.push(examined - previous); previous = examined;
    });
    expect(actual).toEqual(scanFilesRecursive(P, deps, 100));
    expect(actual.truncated).toBe(true);
    expect(batches).toHaveLength(3);
    expect(batches.every(count => count > 0 && count <= 32)).toBe(true);
  });
  it('lets native event-loop work run and preserves traversal failures', async () => {
    let heartbeat = false;
    const beat = new Promise<void>(resolve => setImmediate(() => { heartbeat = true; resolve(); }));
    const deps = { realpath: (p: string) => p, stat: () => 'file' as const, readdir: () => Array.from({ length: 65 }, (_, i) => `f${i}`) };
    await runProjectScanAsync(scanFilesRecursiveSteps(P, deps));
    expect(heartbeat).toBe(true);
    await beat;
    await expect(runProjectScanAsync((function* () { yield; throw Error('scan failed'); })())).rejects.toThrow('scan failed');
    expect(await runProjectScanAsync(scanFilesRecursiveSteps(P, { ...deps, readdir: () => { throw Error('denied'); } }))).toEqual({ files: [], truncated: false });
  });
  it('enforces flat file limits and reports incomplete results', () => {
    const deps = { realpath: (p: string) => p, stat: (_p: string) => 'file' as const, readdir: (_p: string) => ['a', 'b', 'c'] };
    expect(scanFilesRecursive(P, deps, 1)).toEqual({ files: [join(P, 'a')], truncated: true });
    expect(scanFilesRecursive(P, { ...deps, readdir: () => ['a'] }, 1)).toEqual({ files: [join(P, 'a')], truncated: false });
  });
  it('skips caches, prioritizes source, confines links and terminates cycles', () => {
    const readdir = (p: string): string[] => posixKey(p) === '/p' ? ['.pnpm-store', 'aaa', 'force-app', 'escape', 'cycle'] : posixKey(p) === '/p/force-app' ? ['Bot.agent'] : posixKey(p) === '/p/aaa' ? ['noise.txt'] : [];
    const deps = { realpath: (p: string) => /[\\/]escape$/.test(p) ? nativePath('/outside') : /[\\/]cycle$/.test(p) ? P : p, readdir, stat: (p: string) => p.includes('.') ? 'file' as const : 'dir' as const };
    expect(scanFilesRecursive(P, deps, 1)).toEqual({ files: [join(P, 'force-app', 'Bot.agent')], truncated: true });
    expect(scanFilesRecursive(P, deps, 10, p => p.endsWith('.agent'))).toEqual({ files: [join(P, 'force-app', 'Bot.agent')], truncated: false });
  });
  it('bounds directories and examined entries even when no matching files exist', () => {
    let calls = 0;
    const dirs = scanFilesRecursive(P, { realpath: p => p, stat: () => 'dir', readdir: p => { calls++; return posixKey(p) === '/p' ? Array.from({ length: 1002 }, (_, i) => `d${i}`) : []; } });
    expect(dirs.truncated).toBe(true); expect(calls).toBe(1000);
    const entries = scanFilesRecursive(P, { realpath: p => p, stat: () => 'file', readdir: () => Array.from({ length: 20001 }, (_, i) => `f${i}`) }, 4000, () => false);
    expect(entries).toEqual({ files: [], truncated: true });
    expect(scanFilesRecursive(P, { realpath: p => p, stat: () => 'missing', readdir: () => { throw Error('denied'); } }).files).toEqual([]);
  });
});
