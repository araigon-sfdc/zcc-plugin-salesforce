import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { stageSpecSource } from './stage-spec.mjs';

const root = 'C:\\play grounds\\2026-12-12 plugin\\repo\\';
const host = 'D:\\hosts\\zana host';
describe('stageSpecSource', () => {
  it('splices Windows paths without backslashes into string literals', () => {
    const src = [
      "import a from './fixtures/salesforce-navigation.js';",
      "import b from './fixtures/picklist.js';",
      "import c from './fixtures/app.js';",
      "import d from './fixtures/other.js';",
      'import e from "./sdk/x.js";',
      "import f from '../packages/cli/y.js';",
      "import g from '../plugins/salesforce/lib/z.ts';"
    ].join('\n');
    const out = stageSpecSource(src, root, host);
    expect(out).toContain("'./app.js'");
    expect(out).toContain("'C:/play grounds/2026-12-12 plugin/repo/e2e/fixtures/salesforce-navigation.ts'");
    expect(out).toContain("'C:/play grounds/2026-12-12 plugin/repo/e2e/fixtures/picklist.ts'");
    expect(out).toContain("'D:/hosts/zana host/e2e/fixtures/other.js'");
    expect(out).toContain('"D:/hosts/zana host/e2e/sdk/x.js"');
    expect(out).toContain("'D:/hosts/zana host/packages/cli/y.js'");
    expect(out).toContain("'C:/play grounds/2026-12-12 plugin/repo/lib/z.ts'");
    expect(out).not.toMatch(/\\[A-Za-z0-9]/);
  });
  it('keeps posix paths unchanged and JSON-escapes whole-literal paths', () => {
    const out = stageSpecSource("import a from './fixtures/x.js'; join(root, 'plugins/salesforce/lib/p.ts'); join(root, 'packages/q')", '/r/', '/h');
    expect(out).toBe("import a from '/h/e2e/fixtures/x.js'; join(\"/r/\", 'lib/p.ts'); join(\"/h\", 'packages/q')");
    expect(stageSpecSource("join(source, 'plugins/salesforce')", root, host)).toBe(JSON.stringify(root));
  });
  it('produces parseable output for every real spec on Windows-style roots', () => {
    for (const name of readdirSync(new URL('../e2e/', import.meta.url)).filter(n => n.endsWith('.spec.ts'))) {
      const out = stageSpecSource(readFileSync(new URL(`../e2e/${name}`, import.meta.url), 'utf8'), root, host);
      expect(out).not.toMatch(/'[A-Z]:\\/);
      expect(out).not.toMatch(/"[A-Z]:\\(?!\\)/);
    }
  });
});
