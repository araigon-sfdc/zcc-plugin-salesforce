import { join } from 'node:path';

// Windows paths contain backslashes, which become escapes when pasted into a JS string
// literal. Paths spliced into the staged specs therefore use forward slashes (Windows accepts
// them); paths that become whole literals use JSON.stringify.
const fwd = path => path.replaceAll('\\', '/');
const joinForward = (...paths) => fwd(join(...paths.map(fwd)));

/** Rewrite one plugin e2e spec so it runs from the staged folder inside the host checkout. */
export function stageSpecSource(source, root, host) {
  source = source.replaceAll("'./fixtures/salesforce-navigation.js'", "'" + joinForward(root, 'e2e/fixtures/salesforce-navigation.ts') + "'");
  source = source.replaceAll("'./fixtures/picklist.js'", "'" + joinForward(root, 'e2e/fixtures/picklist.ts') + "'");
  source = source.replaceAll("'./fixtures/app.js'", "'./app.js'").replaceAll('"./fixtures/app.js"', '"./app.js"');
  source = source.replaceAll("'./fixtures/", "'" + joinForward(host, 'e2e/fixtures/')).replaceAll('"./fixtures/', '"' + joinForward(host, 'e2e/fixtures/'));
  source = source.replaceAll("'./sdk/", "'" + joinForward(host, 'e2e/sdk/')).replaceAll('"./sdk/', '"' + joinForward(host, 'e2e/sdk/'));
  source = source.replaceAll("'../plugins/salesforce/", "'" + fwd(root)).replaceAll("'../packages/", "'" + joinForward(host, 'packages/'));
  source = source.replaceAll("join(root, 'plugins/salesforce'", "join(" + JSON.stringify(root) + "").replaceAll("join(root, 'plugins/salesforce/package.json')", "join(" + JSON.stringify(root) + ", 'package.json')");
  source = source.replaceAll("join(source, 'plugins/salesforce')", JSON.stringify(root));
  // Fixture servers import plugin modules by subpath, e.g. join(root, 'plugins/salesforce/lib/plugin.ts').
  source = source.replaceAll("join(root, 'plugins/salesforce/", "join(" + JSON.stringify(root) + ", '");
  source = source.replaceAll("join(root, 'packages/", "join(" + JSON.stringify(host) + ", 'packages/");
  source = source.replace(/window\.cc\.extensions\.install\(\{\s*kind:\s*['"]bundled['"],\s*id:\s*['"]salesforce['"]\s*\}\)/g, "Promise.resolve({ ok: true })");
  return source;
}
