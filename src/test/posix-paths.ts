import { resolve, sep } from 'node:path';

/**
 * Tests keep their fake file systems keyed on POSIX literals such as '/proj/a.txt'.
 * Product code runs through the real `node:path`, which on Windows yields
 * 'C:\proj\a.txt'. These helpers map between the two views without touching
 * `node:path`, so the product still sees genuine win32 behavior.
 */

/** Native path as the product produces it -> POSIX form used as a fake-fs key. */
export function posixKey(p: string): string {
  if (sep === '/') return p;
  return p.replace(/^[A-Za-z]:(?=[\\/]|$)/, '').replace(/\\/g, '/');
}

/** Wraps a fake-fs callback so its path argument is normalized to the POSIX key form. */
export function keyed<A extends unknown[], R>(fn: (p: string, ...rest: A) => R): (p: string, ...rest: A) => R {
  return (p, ...rest) => fn(posixKey(p), ...rest);
}

/** Normalizes any paths found in a value (string, array or object values) to POSIX form for assertions. */
export function posixed<T>(value: T): T {
  if (sep === '/') return value;
  if (typeof value === 'string') return posixKey(value) as T;
  if (Array.isArray(value)) return value.map(posixed) as T;
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, posixed(v)])) as T;
  return value;
}

/** POSIX-looking literal ('/proj') -> the absolute native path the product would resolve it to ('C:\\proj' on Windows). */
export function nativePath(p: string): string {
  return sep === '/' ? p : resolve(p);
}

/** Map whose keys are always compared in POSIX form, so native and POSIX spellings of a path hit the same entry. */
export class PosixKeyMap<V> extends Map<string, V> {
  constructor(entries?: Iterable<readonly [string, V]> | null) {
    super();
    for (const [k, v] of entries ?? []) this.set(k, v);
  }
  override get(k: string) { return super.get(posixKey(k)); }
  override set(k: string, v: V) { return super.set(posixKey(k), v); }
  override has(k: string) { return super.has(posixKey(k)); }
  override delete(k: string) { return super.delete(posixKey(k)); }
}

/** realpath for a fake fs: identity unless a POSIX-keyed link maps it elsewhere (targets become native absolute paths). */
export function fakeRealpath(links: Record<string, string> = {}): (p: string) => string {
  const byKey = new Map(Object.entries(links).map(([k, v]) => [posixKey(k), v]));
  return (p) => { const target = byKey.get(posixKey(p)); return nativePath(target ?? p); };
}

/**
 * Read-side file system deps for a fake keyed on POSIX literals. `files` maps a file to its text,
 * `dirs` maps a directory to its entry names. Paths coming from the product are normalized first.
 */
export function memFsDeps(files: Record<string, string>, dirs: Record<string, string[]>) {
  return {
    exists: (path: string) => posixKey(path) in files || posixKey(path) in dirs,
    stat: (path: string): 'file' | 'dir' | 'missing' => (posixKey(path) in dirs ? 'dir' : posixKey(path) in files ? 'file' : 'missing'),
    readFile: (path: string) => files[posixKey(path)] ?? null,
    readdir: (path: string) => dirs[posixKey(path)] ?? [],
    realpath: (path: string) => nativePath(path),
    writeFile: (path: string, content: string) => { files[posixKey(path)] = content; }
  };
}
