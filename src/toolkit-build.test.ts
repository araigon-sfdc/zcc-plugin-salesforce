import { describe, expect, it } from 'vitest';
import { assertToolkitImports, classifyToolkitSource, patchCodeAnalyzerProbe, toPosix } from '../scripts/build-toolkit.mjs';

it.each(['node:sqlite', 'node:test', 'node:fs', 'fs', 'fs/promises'])('allows the runtime built-in %s without an external package', path => {
  expect(() => assertToolkitImports({ 'sdk.mjs': { imports: [{ path, external: true }] } })).not.toThrow();
});

it('retains the closed boundary for packages omitted from the bundle', () => {
  expect(() => assertToolkitImports({ 'sdk.mjs': { imports: [{ path: '@salesforce/core', external: true }] } })).toThrow('Unbundled toolkit dependency: @salesforce/core');
  expect(() => assertToolkitImports({ 'sdk.mjs': { imports: [{ path: 'node:nonexistent', external: true }] } })).toThrow('Unbundled toolkit dependency: node:nonexistent');
});

it('accepts bundled imports and output with no dependencies', () => {
  expect(() => assertToolkitImports({ 'sdk.mjs': { imports: [{ path: './chunk.mjs', external: false }] }, 'chunk.mjs': { imports: [] } })).not.toThrow();
});

it('keeps the Code Analyzer prerequisite probe local without changing other subprocesses', () => {
  const source = 'const plugin = exec("sf", ["plugins", "inspect", "code-analyzer", "--json"], { timeout: 15000 }); const version = exec("sf", ["--version"]);';
  expect(patchCodeAnalyzerProbe(source)).toBe(source.replace('"code-analyzer"', '"@salesforce/plugin-code-analyzer"'));
});

it('rejects a changed or ambiguous upstream Code Analyzer probe', () => {
  const probe = 'exec("sf", ["plugins", "inspect", "code-analyzer", "--json"])';
  expect(() => patchCodeAnalyzerProbe('changed upstream implementation')).toThrow('probe contract changed');
  expect(() => patchCodeAnalyzerProbe(`${probe}; ${probe}`)).toThrow('probe contract changed');
});

it('normalizes Windows separators and leaves POSIX paths unchanged', () => {
  expect(toPosix('C:\\work\\node_modules\\pkg\\index.js')).toBe('C:/work/node_modules/pkg/index.js');
  expect(toPosix('/work/node_modules/pkg/index.js')).toBe('/work/node_modules/pkg/index.js');
});

describe.each([
  ['POSIX', '/work/node_modules/sf-agentic-tools', '/work/node_modules'],
  ['Windows', 'C:\\work\\node_modules\\sf-agentic-tools', 'C:\\work\\node_modules']
])('toolkit source matching with %s paths', (_name, packageRoot, modules) => {
  const sep = packageRoot.includes('\\') ? '\\' : '/';
  const at = (...parts: string[]) => parts.join(sep);
  it('recognizes files inside the toolkit package and the Code Analyzer entry', () => {
    expect(classifyToolkitSource(at(packageRoot, 'dist', 'index.js'), packageRoot)).toMatchObject({ inPackage: true, codeAnalyzer: false });
    expect(classifyToolkitSource(at(packageRoot, 'dist', 'code-analyzer-tools.js'), packageRoot)).toMatchObject({ inPackage: true, codeAnalyzer: true });
    expect(classifyToolkitSource(at(modules, 'sf-agentic-tools-other', 'dist', 'code-analyzer-x.js'), packageRoot)).toMatchObject({ inPackage: false, codeAnalyzer: false });
  });
  it('recognizes the Kerberos negotiate module and the core memory logger', () => {
    expect(classifyToolkitSource(at(modules, 'proxy-agent-negotiate', 'dist', 'index.js'), packageRoot).negotiate).toBe(true);
    expect(classifyToolkitSource(at(modules, '@salesforce', 'core', 'lib', 'logger', 'memoryLogger.js'), packageRoot).memoryLogger).toBe(true);
    expect(classifyToolkitSource(at(modules, '@salesforce', 'core', 'lib', 'logger', 'logger.js'), packageRoot).memoryLogger).toBe(false);
  });
});
