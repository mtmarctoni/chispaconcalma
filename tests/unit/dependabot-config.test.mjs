import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { parse } from 'yaml';

const prerelease = /^(\d+\.\d+\.\d+)-[0-9A-Za-z.-]+$/;

test('exact prerelease pins get no Dependabot version PRs before their stable release', async () => {
  const manifest = JSON.parse(await readFile('package.json', 'utf8'));
  const config = parse(await readFile('.github/dependabot.yml', 'utf8'));
  const npm = config.updates.filter((u) => u['package-ecosystem'] === 'npm');
  assert.equal(npm.length, 1);
  const ignore = npm[0].ignore ?? [];

  const pins = Object.entries({
    ...manifest.dependencies,
    ...manifest.devDependencies,
  }).filter(([, spec]) => prerelease.test(spec));
  // No pins is valid once the tooling is stable: the reverse check below then
  // requires that no ignore rule is left behind.

  for (const [name, spec] of pins) {
    const [, stable] = spec.match(prerelease);
    const rules = ignore.filter((rule) => rule['dependency-name'] === name);
    assert.equal(rules.length, 1, `${name} needs exactly one ignore rule`);
    assert.deepEqual(rules[0].versions, [`< ${stable}`], name);
    assert.equal(rules[0]['update-types'], undefined, name);
  }

  // Rules never silence a stable dependency or a whole ecosystem.
  const pinned = new Set(pins.map(([name]) => name));
  for (const rule of ignore) {
    assert.ok(pinned.has(rule['dependency-name']), rule['dependency-name']);
  }
});
