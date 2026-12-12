import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const wrapper = fileURLToPath(
  new URL('../../scripts/tooling/actionlint.sh', import.meta.url),
);

test('workflow checker explains missing binary and propagates scanner failures', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'actionlint-tooling-'));
  try {
    const missing = spawnSync('/bin/bash', [wrapper], {
      env: { ...process.env, PATH: dir },
      encoding: 'utf8',
    });
    assert.equal(missing.status, 127);
    assert.match(missing.stderr, /actionlint.*not installed/);
    writeFileSync(
      path.join(dir, 'actionlint'),
      '#!/bin/sh\n[ "$1" = "-shellcheck=" ] || exit 29\nexit 17\n',
      { mode: 0o755 },
    );
    const failed = spawnSync('/bin/bash', [wrapper], {
      env: { ...process.env, PATH: dir },
      encoding: 'utf8',
    });
    assert.equal(failed.status, 17, failed.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test(
  'real workflow checker rejects invalid expressions and accepts a corrected workflow',
  {
    skip: spawnSync('actionlint', ['-version']).status !== 0,
  },
  () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'actionlint-fixture-'));
    try {
      const file = path.join(dir, 'fixture.yml');
      for (const [expression, status] of [
        ['unknown.value', 1],
        ['github.sha', 0],
      ]) {
        writeFileSync(
          file,
          `name: Fixture\non: push\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo "$VALUE"\n        env:\n          VALUE: \${{ ${expression} }}\n`,
        );
        const result = spawnSync('/bin/bash', [wrapper, file], {
          encoding: 'utf8',
        });
        assert.equal(result.status, status, result.stderr);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
