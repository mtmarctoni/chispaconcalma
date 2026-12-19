import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { parse } from 'yaml';
import {
  isCurrentDependabotPull,
  eligibleBumpSubject,
  bumpRejectionReason,
  classifyDependabotPull,
  hasPendingRebaseRequest,
  isNewAttentionReason,
  maxRebaseRequests,
  nextRebaseCandidate,
  rebaseCommand,
} from '../../scripts/deployment/dependabot-automerge.mjs';

const sha = 'a'.repeat(40);
const repository = 'mtmarctoni/chispaconcalma';
const author = { login: 'dependabot[bot]' };
const repo = { full_name: repository };
const pull = {
  state: 'open',
  draft: false,
  user: author,
  commits: 1,
  base: { ref: 'main', repo },
  head: { sha, repo },
};

test('only the current single-commit Dependabot PR to main can be merged', () => {
  assert.equal(isCurrentDependabotPull(pull, repository, sha), true);
  for (const change of [
    { state: 'closed' },
    { draft: true },
    { user: { login: 'contributor' } },
    { commits: 2 },
    { base: { ...pull.base, ref: 'other' } },
    { head: { ...pull.head, sha: 'b'.repeat(40) } },
    { head: { ...pull.head, repo: { full_name: 'fork/chispaconcalma' } } },
  ]) {
    assert.equal(
      isCurrentDependabotPull({ ...pull, ...change }, repository, sha),
      false,
    );
  }
});

function signedBump(
  from,
  to,
  subject = `chore(deps): bump urllib3 from ${from} to ${to}`,
) {
  return {
    sha,
    author,
    commit: { message: subject, verification: { verified: true } },
    parents: [{ sha: 'b'.repeat(40) }],
    files: [
      {
        filename: 'requirements.txt',
        status: 'modified',
        additions: 1,
        deletions: 1,
        patch: `@@ -1 +1 @@\n-urllib3==${from}\n+urllib3==${to}`,
      },
    ],
  };
}

test('only verified forward minor and patch bumps qualify', () => {
  for (const [from, to, allowed] of [
    ['1.2.3', '1.2.10', true],
    ['2.9.0', '2.10.0', true],
    ['1.2.3', '2.0.0', false],
    ['1.2.3', '1.2.2', false],
    ['1.2.3', '1.2.3', false],
    ['1.2.3', '1.3.0-rc.1', false],
  ]) {
    const bump = signedBump(from, to);
    assert.equal(
      eligibleBumpSubject(bump, sha),
      allowed ? bump.commit.message : null,
    );
  }
  const bump = signedBump('1.2.3', '1.3.0');
  assert.equal(eligibleBumpSubject(bump, 'b'.repeat(40)), null);
  assert.equal(
    eligibleBumpSubject({ ...bump, author: { login: 'contributor' } }, sha),
    null,
  );
  assert.equal(
    eligibleBumpSubject(
      {
        ...bump,
        commit: { ...bump.commit, verification: { verified: false } },
      },
      sha,
    ),
    null,
  );
});

test('a pip pin with a two-part version qualifies like X.Y.0', () => {
  for (const [from, to, allowed] of [
    ['3.21', '3.22', true],
    ['3.21', '3.21.1', true],
    ['3.21.1', '3.22', true],
    ['3.9', '3.10', true],
    ['3.22', '3.21', false],
    ['3.21', '3.21.0', false],
    ['3.21', '4.0', false],
  ]) {
    const bump = signedBump(
      from,
      to,
      `chore(deps): bump idna from ${from} to ${to}`,
    );
    bump.files[0].patch = `@@ -1 +1 @@\n-idna==${from}\n+idna==${to}`;
    assert.equal(
      eligibleBumpSubject(bump, sha),
      allowed ? bump.commit.message : null,
      `${from} to ${to}`,
    );
  }
  // The pin must keep the exact version text of the signed subject.
  const padded = signedBump(
    '3.21',
    '3.22',
    'chore(deps): bump idna from 3.21 to 3.22',
  );
  padded.files[0].patch = '@@ -1 +1 @@\n-idna==3.21.0\n+idna==3.22.0';
  assert.equal(eligibleBumpSubject(padded, sha), null);
});

test('two-part versions stay manual outside requirements.txt', () => {
  const subject = 'chore(deps): bump astro from 7.4 to 7.5';
  const lockOnly = {
    ...signedBump('7.4', '7.5', subject),
    files: [modifiedFile('pnpm-lock.yaml', '-x', '+y')],
  };
  assert.equal(eligibleBumpSubject(lockOnly, sha), null);
  assert.match(bumpRejectionReason(lockOnly, sha), /X\.Y\.Z/);
  const action = {
    ...signedBump(
      '7.4',
      '7.5',
      'chore(deps): bump actions/cache from 4.2 to 4.3',
    ),
    files: [
      modifiedFile(
        '.github/workflows/checks.yml',
        `-      - uses: actions/cache@${'a'.repeat(40)} # v4.2`,
        `+      - uses: actions/cache@${'b'.repeat(40)} # v4.3`,
      ),
    ],
  };
  assert.equal(eligibleBumpSubject(action, sha), null);
});

test('a signed security update qualifies only within the same major', () => {
  for (const [to, qualifies] of [
    ['2.8.0', true],
    ['3.0.0', false],
  ]) {
    const subject = `chore(deps): [Security] Bump urllib3 from 2.6.3 to ${to}`;
    const bump = signedBump('2.6.3', to, subject);
    assert.equal(eligibleBumpSubject(bump, sha), qualifies ? subject : null);
  }
});

test('the signed subject must match the sole change to the dependency pin', () => {
  const bump = signedBump('2.6.3', '2.8.0');
  const [file] = bump.files;
  assert.equal(eligibleBumpSubject(bump, sha), bump.commit.message);
  assert.equal(
    eligibleBumpSubject(
      signedBump(
        '2.6.3',
        '2.8.0',
        'chore(deps): bump the dependencies group with 2 updates',
      ),
      sha,
    ),
    null,
  );
  assert.equal(
    eligibleBumpSubject(
      { ...bump, files: [file, { filename: '.github/workflows/checks.yml' }] },
      sha,
    ),
    null,
  );
  assert.equal(
    eligibleBumpSubject({ ...bump, parents: [...bump.parents, { sha }] }, sha),
    null,
  );
  for (const change of [
    { filename: 'pnpm-lock.yaml' },
    { status: 'renamed' },
    { additions: 2 },
    { patch: undefined },
    { patch: file.patch.replace('+urllib3==2.8.0', '+urllib3==3.0.0') },
    { patch: file.patch.replaceAll('urllib3', 'requests') },
    { patch: `${file.patch}\n-requests==2.0.0\n+requests==3.0.0` },
  ]) {
    assert.equal(
      eligibleBumpSubject({ ...bump, files: [{ ...file, ...change }] }, sha),
      null,
    );
  }
});

function modifiedFile(filename, ...hunks) {
  const lines = hunks.join('\n').split('\n');
  return {
    filename,
    status: 'modified',
    additions: lines.filter((line) => line.startsWith('+')).length,
    deletions: lines.filter((line) => line.startsWith('-')).length,
    patch: hunks.join('\n'),
  };
}

function pnpmLock(name, version, specifier = `^${version}`) {
  return {
    lockfileVersion: '9.0',
    settings: { autoInstallPeers: true },
    importers: {
      '.': {
        dependencies: {
          [name]: { specifier, version },
          react: { specifier: '^19.3.1', version: '19.3.1' },
        },
      },
    },
    packages: {
      [`${name}@${version}`]: { resolution: { integrity: 'sha512-YWJj' } },
      'react@19.3.1': { resolution: { integrity: 'sha512-ZGVm' } },
    },
    snapshots: { [`${name}@${version}`]: {}, 'react@19.3.1': {} },
  };
}

test('accepts a scoped pnpm minor bump with a manifest and lockfile update', () => {
  const subject = 'chore(deps-dev): bump @astrojs/check from 0.9.12 to 0.10.0';
  const manifest = modifiedFile(
    'package.json',
    '@@ -27 +27 @@\n-    "@astrojs/check": "^0.9.12",\n+    "@astrojs/check": "^0.10.0",',
  );
  const lock = modifiedFile(
    'pnpm-lock.yaml',
    "@@ -64,2 +64,2 @@\n-  '@astrojs/check@0.9.12':\n-    resolution: {integrity: sha512-old}\n+  '@astrojs/check@0.10.0':\n+    resolution: {integrity: sha512-new}",
  );
  const bump = { ...signedBump('', '', subject), files: [manifest, lock] };
  const locks = [
    pnpmLock('@astrojs/check', '0.9.12'),
    pnpmLock('@astrojs/check', '0.10.0'),
  ];
  assert.equal(eligibleBumpSubject(bump, sha, '', locks), subject);
  for (const files of [
    [manifest],
    [manifest, { ...lock, patch: undefined }],
    [manifest, lock, modifiedFile('pnpm-workspace.yaml', '-a\n+b')],
    [
      {
        ...manifest,
        patch: manifest.patch.replace('^0.10.0', '^1.0.0'),
      },
      lock,
    ],
  ]) {
    assert.equal(eligibleBumpSubject({ ...bump, files }, sha, '', locks), null);
  }
});

for (const name of ['cf', '@cloudflare/build-output-utils']) {
  test(`keeps ${name} patches open for manual review`, () => {
    const subject = `chore(deps-dev): bump ${name} from 1.0.0 to 1.0.1`;
    const manifest = modifiedFile(
      'package.json',
      `-    "${name}": "1.0.0",\n+    "${name}": "1.0.1",`,
    );
    const lock = modifiedFile(
      'pnpm-lock.yaml',
      `-  '${name}@1.0.0':\n+  '${name}@1.0.1':`,
    );
    const bump = { ...signedBump('', '', subject), files: [manifest, lock] };
    const locks = [
      pnpmLock(name, '1.0.0', '1.0.0'),
      pnpmLock(name, '1.0.1', '1.0.1'),
    ];
    assert.equal(eligibleBumpSubject(bump, sha, '', locks), null);
    assert.match(bumpRejectionReason(bump, sha), /requires a staging dry run/);
  });
}

test('accepts a pnpm lockfile-only patch while keeping major bumps manual', () => {
  const subject = 'chore(deps): bump astro from 7.4.13 to 7.4.14';
  const lock = modifiedFile(
    'pnpm-lock.yaml',
    '@@ -64,2 +64,2 @@\n-  astro@7.4.13:\n-    resolution: {integrity: sha512-old}\n+  astro@7.4.14:\n+    resolution: {integrity: sha512-new}',
  );
  const bump = { ...signedBump('', '', subject), files: [lock] };
  const locks = [
    pnpmLock('astro', '7.4.13'),
    pnpmLock('astro', '7.4.14', '^7.4.13'),
  ];
  assert.equal(eligibleBumpSubject(bump, sha, '', locks), subject);
  assert.equal(eligibleBumpSubject(bump, sha), null);
  assert.equal(
    eligibleBumpSubject(
      {
        ...bump,
        commit: { ...bump.commit, message: subject.replace('7.4.14', '8.0.0') },
        files: [{ ...lock, patch: lock.patch.replace('7.4.14', '8.0.0') }],
      },
      sha,
      '',
      locks,
    ),
    null,
  );
});

test('pnpm rejects unrelated importer, registry and settings changes', () => {
  const subject = 'chore(deps): bump astro from 7.4.13 to 7.4.14';
  const lock = modifiedFile(
    'pnpm-lock.yaml',
    '@@ -64 +64 @@\n-  astro@7.4.13:\n+  astro@7.4.14:',
  );
  const bump = { ...signedBump('', '', subject), files: [lock] };
  const before = pnpmLock('astro', '7.4.13');
  const after = pnpmLock('astro', '7.4.14', '^7.4.13');
  for (const tamper of [
    (lock) => {
      lock.importers['.'].dependencies.react.version = '20.0.0';
    },
    (lock) => {
      lock.settings.autoInstallPeers = false;
    },
    (lock) => {
      lock.packages['react@19.3.1'].resolution.integrity = 'sha512-YWJj';
    },
    (lock) => {
      lock.packages['astro@7.4.14'].resolution.tarball =
        'https://example.com/package.tgz';
    },
    (lock) => {
      lock.snapshots['react@19.3.1'].dependencies = { unrelated: '2.0.0' };
    },
  ]) {
    const changed = structuredClone(after);
    tamper(changed);
    assert.equal(eligibleBumpSubject(bump, sha, '', [before, changed]), null);
  }
  const wrongBase = pnpmLock('astro', '7.4.12');
  assert.equal(eligibleBumpSubject(bump, sha, '', [wrongBase, after]), null);
});

test('accepts a patch to the same SHA-pinned action across workflows', () => {
  const subject = 'chore(deps): bump actions/checkout from v6.0.1 to v6.0.2';
  const oldRef = 'a'.repeat(40);
  const newRef = 'c'.repeat(40);
  const diff = `@@ -22 +22 @@\n-      - uses: actions/checkout@${oldRef} # v6\n+      - uses: actions/checkout@${newRef} # v6.0.2`;
  const checks = modifiedFile('.github/workflows/checks.yml', diff);
  const preview = modifiedFile('.github/workflows/preview.yml', diff);
  const bump = { ...signedBump('', '', subject), files: [checks, preview] };
  assert.equal(eligibleBumpSubject(bump, sha), subject);
  for (const changed of [
    modifiedFile(checks.filename, diff, '@@ -28 +28 @@\n-  read\n+  write'),
    { ...checks, patch: diff.replace(newRef, 'v6.0.2') },
    {
      ...checks,
      patch: diff.replaceAll('actions/checkout', 'actions/setup-node'),
    },
    { ...checks, patch: diff.replace(newRef, 'd'.repeat(40)) },
    { ...checks, patch: diff.replace('+      ', '@@ -30 +30 @@\n+      ') },
    { ...checks, patch: diff.replace('# v6.0.2', '# v7.0.0') },
    { ...checks, additions: 2 },
    { ...checks, filename: '.github/dependabot.yml' },
  ]) {
    assert.equal(
      eligibleBumpSubject({ ...bump, files: [changed, preview] }, sha),
      null,
    );
  }
  assert.equal(
    eligibleBumpSubject(
      {
        ...bump,
        commit: {
          ...bump.commit,
          message: subject.replace('v6.0.2', 'v7.0.0'),
        },
      },
      sha,
    ),
    null,
  );
});

test('a third-party action needs approval for the exact replacement SHA', () => {
  const subject = 'chore(deps): bump pnpm/action-setup from 4.2.0 to 4.2.1';
  const oldRef = 'a'.repeat(40);
  const newRef = 'b'.repeat(40);
  const workflow = modifiedFile(
    '.github/workflows/checks.yml',
    `@@ -26 +26 @@\n-      - uses: pnpm/action-setup@${oldRef} # v4\n+      - uses: pnpm/action-setup@${newRef} # v4.2.1`,
  );
  const bump = { ...signedBump('', '', subject), files: [workflow] };
  assert.equal(eligibleBumpSubject(bump, sha), null);
  assert.equal(eligibleBumpSubject(bump, sha, 'pnpm/action-setup@*'), null);
  assert.equal(
    eligibleBumpSubject(bump, sha, `pnpm/action-setup@${newRef}`),
    subject,
  );
});

test('the workflow refuses an incomplete commit file list', async () => {
  const preview = parse(
    await readFile('.github/workflows/preview.yml', 'utf8'),
  );
  const step = preview.jobs['classify-dependabot'].steps.find(
    (candidate) => candidate.id === 'eligible',
  );
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const classify = new AsyncFunction(
    'require',
    'process',
    'github',
    'context',
    'core',
    step.with.script,
  );
  const bump = signedBump('1.2.3', '1.2.4');
  for (const changedFiles of [1, 2]) {
    const result = await classify(
      createRequire(new URL('../../package.json', import.meta.url)),
      {
        env: {
          EXPECTED_SHA: sha,
          GITHUB_REPOSITORY: repository,
          PR_NUMBER: '1',
        },
      },
      {
        rest: {
          pulls: {
            get: async () => ({
              data: { ...pull, changed_files: changedFiles },
            }),
          },
          repos: { getCommit: async () => ({ data: bump }) },
        },
      },
      { repo: { owner: 'mtmarctoni', repo: 'chispaconcalma' } },
      { setOutput() {} },
    );
    assert.equal(result, changedFiles === 1);
  }
});

test('the merge job waits for successful Preview and sends GitHub the checked head SHA', async () => {
  const preview = parse(
    await readFile('.github/workflows/preview.yml', 'utf8'),
  );
  const job = preview.jobs['merge-dependabot'];
  const classify = preview.jobs['classify-dependabot'];
  assert.deepEqual(classify.needs, ['identify', 'e2e', 'notify']);
  assert.match(classify.if, /DEPENDABOT_AUTOMERGE_ENABLED == 'true'/);
  assert.equal(classify.environment, undefined);
  assert.deepEqual(job.needs, ['identify', 'classify-dependabot']);
  assert.equal(job.if, "needs.classify-dependabot.outputs.subject != ''");
  assert.doesNotMatch(job.if, /always\(|failure\(|cancelled\(|success\(/);
  assert.equal(job.environment, 'dependabot-automerge');
  assert.equal(job.env.EXPECTED_SHA, '${{ needs.identify.outputs.sha }}');
  const merge = job.steps.at(-1);
  assert.match(
    job.steps.find((step) => step.id === 'app').with['permission-workflows'],
    /workflow_update == 'true' && 'write'/,
  );
  assert.match(
    merge.with.script,
    /pulls\.merge\(\{\s*\.\.\.params, sha, merge_method: 'squash'/,
  );
});

test('every refused bump gets a reason the developer can act on', () => {
  const reason = (bump) => {
    assert.equal(eligibleBumpSubject(bump, sha), null);
    return bumpRejectionReason(bump, sha);
  };
  const bump = signedBump('1.2.3', '1.3.0');
  assert.match(
    reason(signedBump('1.2.3', '2.0.0')),
    /1\.2\.3 to 2\.0\.0.*major/,
  );
  assert.match(reason(signedBump('1.2.3', '1.3.0-rc.1')), /prerelease/);
  assert.match(
    reason({ ...bump, author: { login: 'contributor' } }),
    /not authored by Dependabot/,
  );
  assert.match(
    reason({
      ...bump,
      commit: { ...bump.commit, verification: { verified: false } },
    }),
    /no verified signature/,
  );
  assert.match(
    reason({ ...bump, files: [...bump.files, modifiedFile('README.md')] }),
    /more than the `urllib3` version pin/,
  );
  assert.match(
    reason({ ...bump, files: [modifiedFile('pnpm-lock.yaml')] }),
    /pnpm-lock\.yaml changes more than `urllib3`/,
  );
  // A scoped package name must not turn into a mention in the PR comment.
  const scoped = signedBump(
    '1.2.3',
    '1.3.0',
    'chore(deps-dev): bump @types/node from 1.2.3 to 1.3.0',
  );
  assert.doesNotMatch(reason(scoped).replaceAll(/`[^`]*`/g, ''), /@/);
  assert.match(reason(scoped), /`@types\/node`/);
  assert.match(
    bumpRejectionReason(bump, 'b'.repeat(40)),
    /no longer the PR head/,
  );
});

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
async function previewJob(name) {
  const preview = parse(
    await readFile('.github/workflows/preview.yml', 'utf8'),
  );
  return preview.jobs[name];
}
const queuePath = '.github/workflows/dependabot-rebase-queue.yml';
async function queueJob(name) {
  return parse(await readFile(queuePath, 'utf8')).jobs[name];
}
function runScript(script, { env, github, context, core }) {
  return new AsyncFunction(
    'require',
    'process',
    'github',
    'context',
    'core',
    script,
  )(
    createRequire(new URL('../../package.json', import.meta.url)),
    { env },
    github,
    {
      repo: { owner: 'mtmarctoni', repo: 'chispaconcalma' },
      serverUrl: 'https://github.com',
      runId: 1,
      ...context,
    },
    core,
  );
}
function recordingCore() {
  const outputs = {};
  const summary = { addHeading: () => summary, addRaw: () => summary };
  summary.write = async () => {};
  return {
    outputs,
    failed: [],
    setOutput: (key, value) => (outputs[key] = value),
    setFailed(message) {
      this.failed.push(message);
    },
    notice() {},
    summary,
  };
}

test('classification reports why a Dependabot PR is not eligible', async () => {
  const job = await previewJob('classify-dependabot');
  assert.equal(job.outputs.reason, '${{ steps.eligible.outputs.reason }}');
  const { script } = job.steps.find((step) => step.id === 'eligible').with;
  const core = recordingCore();
  const result = await runScript(script, {
    env: { EXPECTED_SHA: sha, GITHUB_REPOSITORY: repository, PR_NUMBER: '1' },
    github: {
      rest: {
        pulls: {
          get: async () => ({ data: { ...pull, changed_files: 1 } }),
        },
        repos: {
          getCommit: async () => ({ data: signedBump('1.2.3', '2.0.0') }),
        },
      },
    },
    core,
  });
  assert.equal(result, false);
  assert.equal(core.outputs.subject, undefined);
  assert.match(core.outputs.reason, /major/);
});

test('a merge GitHub refuses is reported, while other errors fail the job', async () => {
  const job = await previewJob('merge-dependabot');
  assert.equal(job.outputs.merged, '${{ steps.merge.outputs.merged }}');
  assert.equal(job.outputs.refused, '${{ steps.merge.outputs.refused }}');
  const { script } = job.steps.at(-1).with;
  const attempt = async (merge) => {
    const core = recordingCore();
    await runScript(script, {
      env: { EXPECTED_SHA: sha, GITHUB_REPOSITORY: repository, PR_NUMBER: '1' },
      github: {
        rest: { pulls: { get: async () => ({ data: pull }), merge } },
      },
      core,
    });
    return core;
  };
  const refusal = (status) => async () => {
    throw Object.assign(new Error('Repository rule violations found'), {
      status,
    });
  };

  const merged = await attempt(async () => ({ data: { merged: true } }));
  assert.deepEqual(merged.outputs, { merged: 'true' });
  for (const status of [405, 409]) {
    const refused = await attempt(refusal(status));
    assert.deepEqual(refused.outputs, {
      refused: 'Repository rule violations found',
    });
    assert.deepEqual(refused.failed, []);
  }
  await assert.rejects(attempt(refusal(403)), /rule violations/);
  await assert.rejects(attempt(refusal(500)), /rule violations/);
  const unmerged = await attempt(async () => ({
    data: { merged: false, message: 'not merged' },
  }));
  assert.deepEqual(unmerged.failed, ['not merged']);
  assert.deepEqual(unmerged.outputs, {});
});

function reportStep(job) {
  return job.steps.find(
    (step) => step.name === 'Tell the developer why this update stays open',
  );
}

test('an unmerged Dependabot PR gets one comment explaining why', async () => {
  const job = await previewJob('report-dependabot');
  assert.deepEqual(job.needs, [
    'identify',
    'upload',
    'classify-dependabot',
    'merge-dependabot',
  ]);
  assert.match(job.if, /^!cancelled\(\) &&/);
  assert.doesNotMatch(job.if, /always\(\)/);
  assert.match(job.if, /classify-dependabot\.result != 'skipped'/);
  assert.match(job.if, /merge-dependabot\.outputs\.merged != 'true'/);
  assert.deepEqual(job.permissions, {
    contents: 'read',
    'pull-requests': 'write',
  });
  assert.equal(job.environment, undefined);
  assert.doesNotMatch(JSON.stringify(job), /secrets\./);

  const step = reportStep(job);
  const report = async (env, head = sha, existing = []) => {
    const comments = [];
    await runScript(step.with.script, {
      env: { EXPECTED_SHA: sha, PR_NUMBER: '7', ...env },
      github: {
        paginate: async (method, params) => (await method(params)).data,
        rest: {
          pulls: {
            get: async () => ({
              data: { state: env.STATE ?? 'open', head: { sha: head } },
            }),
          },
          issues: {
            createComment: async (comment) => comments.push(comment),
            listComments: async () => ({ data: existing }),
          },
          repos: {
            compareCommitsWithBasehead: async () => ({
              data: { behind_by: env.BEHIND_BY },
            }),
          },
        },
      },
      core: recordingCore(),
    });
    return comments;
  };

  const [manual] = await report({
    ELIGIBLE: 'false',
    REASON: '1.2.3 to 2.0.0 is a major or non-forward change',
  });
  assert.equal(manual.issue_number, 7);
  assert.match(manual.body, /Not merged automatically: 1\.2\.3 to 2\.0\.0/);
  const [behind] = await report({
    ELIGIBLE: 'true',
    REFUSED: 'Repository rule violations found',
  });
  assert.match(behind.body, /GitHub refused it: Repository rule violations/);
  assert.match(behind.body, /up to date with `main`.*review threads/);
  // Without the queue, a branch that is behind needs the developer.
  const [manualRebase] = await report({
    ELIGIBLE: 'true',
    REFUSED: 'rule violations',
    BEHIND_BY: 3,
  });
  assert.match(manualRebase.body, /behind `main`: ask Dependabot to rebase/);
  assert.doesNotMatch(manualRebase.body, /@dependabot/);
  assert.deepEqual(await report({ ELIGIBLE: 'false', STATE: 'closed' }), []);
  // A Dependabot command inside a bot comment would be parsed by Dependabot.
  assert.doesNotMatch(behind.body, /@dependabot/);
  // With the rebase queue on, being behind main is routine and stays quiet.
  const queued = { ...{ ELIGIBLE: 'true', REFUSED: 'rule violations' } };
  assert.equal(
    step.env.REBASE_ENABLED,
    '${{ vars.DEPENDABOT_REBASE_ENABLED }}',
  );
  assert.deepEqual(
    await report({ ...queued, REBASE_ENABLED: 'true', BEHIND_BY: 2 }),
    [],
  );
  assert.equal(
    (await report({ ...queued, REBASE_ENABLED: 'true', BEHIND_BY: 0 })).length,
    1,
  );
  const [crashed] = await report({
    ELIGIBLE: 'false',
    CLASSIFY_RESULT: 'failure',
  });
  assert.match(crashed.body, /classification job ended as failure/);
  const [failed] = await report({ ELIGIBLE: 'true', MERGE_RESULT: 'failure' });
  assert.match(failed.body, /merge job ended as failure/);
  assert.deepEqual(await report({ ELIGIBLE: 'false' }, 'b'.repeat(40)), []);

  // A Dependabot rebase reruns the job on a new head with the same reason.
  const major = {
    ELIGIBLE: 'false',
    REASON: '6.5.0 to 7.2.0 is a major or non-forward change',
  };
  const bot = (body) => ({ user: { login: 'github-actions[bot]' }, body });
  assert.match(
    manual.body,
    /^<!-- dependabot-attention: \S+ -->\n@mtmarctoni /,
  );
  const [first] = await report(major);
  assert.deepEqual(await report(major, sha, [bot(first.body)]), []);
  // The commit and run links change per head; only the reason is compared.
  assert.deepEqual(
    await report(major, sha, [bot(first.body.replace(sha, 'c'.repeat(40)))]),
    [],
  );
  // A changed reason is posted again, compared with the latest comment only.
  assert.equal(
    (await report(major, sha, [bot(first.body), bot(manual.body)])).length,
    1,
  );
  // Copying the workflow's comment does not silence it.
  assert.equal(
    (
      await report(major, sha, [
        { user: { login: 'someone' }, body: first.body },
      ])
    ).length,
    1,
  );
});

test('the attention reason is compared with the latest workflow comment', async () => {
  const why =
    'Not merged automatically: 6.5.0 to 7.2.0 is a major or non-forward change.';
  const legacy = `@mtmarctoni **Needs developer attention**\n\n${why}\n\nChecks and preview E2E passed for this commit.\nCommit: \`${sha}\``;
  const marked = (reason) =>
    `<!-- dependabot-attention: ${encodeURIComponent(reason)} -->\n@mtmarctoni **Needs developer attention**\n\n(prose may change)`;
  const bot = { login: 'github-actions[bot]' };
  const isNew = (comments) =>
    isNewAttentionReason({
      github: {
        paginate: async (method, params) => {
          assert.deepEqual(params, {
            owner: 'o',
            repo: 'r',
            issue_number: 7,
            per_page: 100,
          });
          return comments;
        },
        rest: { issues: { listComments: () => {} } },
      },
      repo: { owner: 'o', repo: 'r' },
      number: 7,
      why,
    });

  assert.equal(await isNew([]), true);
  // Comments posted before the hidden marker existed still count.
  assert.equal(await isNew([{ user: bot, body: legacy }]), false);
  // The marker decides, not the visible text.
  assert.equal(await isNew([{ user: bot, body: marked(why) }]), false);
  assert.equal(
    await isNew([{ user: bot, body: marked('other reason') }]),
    true,
  );
  assert.equal(
    await isNew([
      { user: bot, body: legacy },
      { user: bot, body: marked('the classification job ended as failure') },
    ]),
    true,
  );
  // Another user's comment with the same text is ignored.
  assert.equal(
    await isNew([{ user: { login: 'someone' }, body: legacy }]),
    true,
  );
  // Other workflow comments, such as "Ready for developer review", are skipped.
  assert.equal(
    await isNew([
      { user: bot, body: legacy },
      { user: bot, body: '@mtmarctoni **Ready for developer review**' },
    ]),
    false,
  );
  // A marker that cannot be decoded counts as a different reason, not a crash.
  assert.equal(
    await isNew([
      {
        user: bot,
        body: '<!-- dependabot-attention: %E0%A4%A -->\n@mtmarctoni **Needs developer attention**',
      },
    ]),
    true,
  );
});

test('the preview comment mentions the developer only for PRs by others or failing bots', async () => {
  const job = await previewJob('notify');
  const step = job.steps.at(-1);
  const notify = async (user, e2e = 'success') => {
    const calls = { comments: [], statuses: [] };
    await runScript(step.with.script, {
      env: {
        DEPLOY_SHA: sha,
        PR_NUMBER: '7',
        E2E_RESULT: e2e,
        UPLOAD_RESULT: 'success',
      },
      github: {
        rest: {
          pulls: {
            // The author must come from the PR that gets the comment.
            get: async ({ pull_number }) => {
              assert.equal(pull_number, 7);
              return { data: { number: pull_number, user } };
            },
          },
          repos: {
            createCommitStatus: async ({ state }) => calls.statuses.push(state),
          },
          issues: {
            createComment: async (comment) => calls.comments.push(comment),
          },
        },
      },
      context: {
        payload: { workflow_run: { html_url: 'checks' } },
      },
      core: recordingCore(),
    });
    return calls;
  };
  const owner = { login: 'yolanda', type: 'User' };
  const developer = { login: 'mtmarctoni', type: 'User' };
  const bot = { login: 'dependabot[bot]', type: 'Bot' };

  // Every case sets the commit status, whether or not it also comments.
  const passing = await notify(owner);
  assert.deepEqual(passing.statuses, ['success']);
  const [ready] = passing.comments;
  assert.equal(ready.issue_number, 7);
  assert.match(ready.body, /^@mtmarctoni \*\*Ready for developer review\*\*/);
  const failed = await notify(owner, 'failure');
  assert.deepEqual(failed.statuses, ['failure']);
  assert.match(failed.comments[0].body, /^@mtmarctoni \*\*Not ready/);
  // The developer's own PRs and passing bot PRs only get the commit status.
  assert.deepEqual(await notify(developer), {
    comments: [],
    statuses: ['success'],
  });
  assert.deepEqual(await notify(developer, 'failure'), {
    comments: [],
    statuses: ['failure'],
  });
  assert.deepEqual(await notify(bot), { comments: [], statuses: ['success'] });
  // A failed bot preview never reaches report-dependabot, so it is announced here.
  const failedBot = await notify(bot, 'failure');
  assert.equal(failedBot.comments.length, 1);
  assert.deepEqual(failedBot.statuses, ['failure']);
});

// A fake repository: each PR is an eligible pip bump unless stated otherwise.
function fakeGitHub(pulls) {
  const bySha = new Map(pulls.map((entry) => [entry.sha, entry]));
  const byNumber = new Map(pulls.map((entry) => [entry.number, entry]));
  const rest = {
    pulls: {
      list: 'pulls.list',
      get: async ({ pull_number: number }) => {
        const entry = byNumber.get(number);
        return {
          data: {
            ...pull,
            user: entry.user ?? author,
            head: { sha: entry.sha, repo },
            changed_files: 1,
          },
        };
      },
    },
    issues: { listComments: 'issues.listComments' },
    repos: {
      getCommit: async ({ ref }) => {
        if (bySha.get(ref).unreadable) throw new Error('Server Error');
        const bump = signedBump('1.2.3', bySha.get(ref).to ?? '1.2.4');
        return {
          data: {
            ...bump,
            sha: ref,
            commit: { ...bump.commit, committer: { date: bySha.get(ref).at } },
          },
        };
      },
      compareCommitsWithBasehead: async ({ basehead }) => ({
        data: { behind_by: bySha.get(basehead.split('...')[1]).behind ?? 1 },
      }),
      getCombinedStatusForRef: async ({ ref }) => ({
        data: {
          state: bySha.get(ref).status ?? 'pending',
          statuses: [{ updated_at: bySha.get(ref).statusAt ?? recently }],
        },
      }),
    },
  };
  return {
    rest,
    paginate: async (endpoint, params) =>
      endpoint === 'pulls.list'
        ? pulls.map((entry) => ({
            number: entry.number,
            user: entry.user ?? author,
            head: { sha: entry.sha },
          }))
        : (byNumber.get(params.issue_number).comments ?? []),
  };
}
const head = (letter) => letter.repeat(40);
const at = '2026-12-05T20:00:00Z';
const now = Date.parse('2026-12-05T20:30:00Z');
const recently = '2026-12-05T20:25:00Z';
const pick = (pulls) =>
  nextRebaseCandidate({
    github: fakeGitHub(pulls),
    repo: { owner: 'mtmarctoni', repo: 'chispaconcalma' },
    repository,
    now,
  });

test('the rebase queue picks the oldest eligible PR that is behind main', async () => {
  assert.deepEqual(
    await pick([
      { number: 5, sha: head('c'), at, to: '2.0.0' },
      { number: 6, sha: head('d'), at, user: { login: 'contributor' } },
      { number: 7, sha: head('e'), at },
      { number: 8, sha: head('f'), at },
    ]),
    { number: 7, sha: head('e'), since: at },
  );
  assert.equal(await pick([]), null);
  assert.equal(
    await pick([{ number: 5, sha: head('c'), at, to: '2.0.0' }]),
    null,
  );
});

test('the rebase queue waits while another eligible update is in flight', async () => {
  const behind = { number: 7, sha: head('e'), at };
  // Up to date with checks pending or passed: its own run will merge it.
  for (const status of ['pending', 'success']) {
    assert.equal(
      await pick([
        behind,
        { number: 8, sha: head('f'), at, behind: 0, status },
      ]),
      null,
    );
  }
  // The same holds when the in-flight PR is the older one.
  assert.equal(
    await pick([{ number: 6, sha: head('d'), at, behind: 0 }, behind]),
    null,
  );
  // Up to date but quiet for too long, e.g. a refused merge or a cancelled
  // run: it is not going to merge by itself and must not hold the queue.
  for (const status of ['pending', 'success']) {
    const stale = {
      number: 6,
      sha: head('d'),
      at: '2026-12-05T19:00:00Z',
      behind: 0,
      status,
      statusAt: '2026-12-05T19:59:00Z',
    };
    assert.equal((await pick([stale, behind])).number, 7);
  }
  // A PR that cannot be read is skipped instead of failing the whole queue.
  assert.equal(
    (await pick([{ number: 6, sha: head('d'), at, unreadable: true }, behind]))
      .number,
    7,
  );
  // An up-to-date PR whose checks failed must not starve the others.
  assert.equal(
    (
      await pick([
        { number: 6, sha: head('d'), at, behind: 0, status: 'failure' },
        behind,
      ])
    ).number,
    7,
  );
  // A rebase already requested on any behind PR also holds the queue.
  const requested = [
    {
      body: `${rebaseCommand}\n`,
      created_at: '2026-12-05T20:10:00Z',
      author_association: 'OWNER',
    },
  ];
  assert.equal(
    await pick([
      behind,
      { number: 8, sha: head('f'), at, comments: requested },
    ]),
    null,
  );
});

test('the rebase queue stops asking a head that ignored repeated requests', async () => {
  const request = (created_at, author_association = 'OWNER') => ({
    body: rebaseCommand,
    created_at,
    author_association,
  });
  const committed = '2026-12-05T17:00:00Z';
  // None pending: the newest request is more than an hour old.
  const dropped = [
    request('2026-12-05T17:10:00Z'),
    request('2026-12-05T18:15:00Z'),
    request('2026-12-05T19:20:00Z'),
  ];
  const stuck = { number: 6, sha: head('d'), at: committed, comments: dropped };
  const behind = { number: 7, sha: head('e'), at };
  const pickWarning = async (pulls) => {
    const warnings = [];
    const next = await nextRebaseCandidate({
      github: fakeGitHub(pulls),
      repo: { owner: 'mtmarctoni', repo: 'chispaconcalma' },
      repository,
      now,
      warn: (message) => warnings.push(message),
    });
    return { next, warnings };
  };
  assert.equal(maxRebaseRequests, 3);
  // Dropped requests are retried until the limit.
  const retried = await pickWarning([
    { ...stuck, comments: dropped.slice(1) },
    behind,
  ]);
  assert.equal(retried.next.number, 6);
  assert.deepEqual(retried.warnings, []);
  // At the limit, the PR is reported and the next one gets its turn.
  const skipped = await pickWarning([stuck, behind]);
  assert.equal(skipped.next.number, 7);
  assert.deepEqual(skipped.warnings, [
    'PR #6 ignored 3 rebase requests since its last commit; rebase it by hand.',
  ]);
  assert.equal((await pickWarning([stuck])).next, null);
  // Requests before the current head, or from outsiders, do not count.
  for (const comments of [
    [request('2026-12-05T16:50:00Z'), ...dropped.slice(1)],
    [request('2026-12-05T17:10:00Z', 'NONE'), ...dropped.slice(1)],
  ]) {
    const { next, warnings } = await pickWarning([{ ...stuck, comments }]);
    assert.equal(next.number, 6);
    assert.deepEqual(warnings, []);
  }
});

test('a rebase request stops counting once Dependabot pushed or an hour passed', async () => {
  const pending = (
    created_at,
    since,
    body = rebaseCommand,
    author_association = 'OWNER',
  ) =>
    hasPendingRebaseRequest({
      github: {
        rest: { issues: {} },
        paginate: async () => [{ body, created_at, author_association }],
      },
      repo: {},
      number: 7,
      since,
      now,
    });
  assert.equal(rebaseCommand, '@dependabot rebase');
  assert.equal(await pending('2026-12-05T20:10:00Z', at), true);
  assert.equal(await pending('2026-12-05T19:50:00Z', at), false);
  assert.equal(
    await pending('2026-12-05T19:20:00Z', '2026-12-05T19:00:00Z'),
    false,
  );
  assert.equal(await pending('2026-12-05T20:10:00Z', ''), true);
  // Anyone can comment on a public repository; only writers can hold the queue.
  for (const [association, counts] of [
    ['COLLABORATOR', true],
    ['MEMBER', true],
    ['CONTRIBUTOR', false],
    ['NONE', false],
    [null, false],
  ]) {
    assert.equal(
      await pending('2026-12-05T20:10:00Z', at, rebaseCommand, association),
      counts,
    );
  }
  assert.equal(
    await pending(
      '2026-12-05T20:10:00Z',
      at,
      'Please do not @dependabot rebase',
    ),
    false,
  );
});

test('Preview starts the rebase queue after Dependabot and main Checks only', async () => {
  const caller = await previewJob('rebase-queue');
  assert.equal(caller.uses, `./${queuePath}`);
  // The queue restarts from every Dependabot PR run and every push to main,
  // never from a fork, and never in a cancelled run.
  assert.match(caller.if, /^!cancelled\(\) &&/);
  assert.doesNotMatch(caller.if, /always\(\)/);
  assert.match(caller.if, /head_repository\.full_name == github\.repository/);
  assert.match(
    caller.if,
    /workflow_run\.event == 'push' && github\.event\.workflow_run\.head_branch == 'main'/,
  );
  assert.match(
    caller.if,
    /workflow_run\.event == 'pull_request' && startsWith\(github\.event\.workflow_run\.head_branch, 'dependabot\/'\)/,
  );
  assert.deepEqual(caller.needs, ['classify-dependabot', 'merge-dependabot']);
  assert.deepEqual(caller.permissions, {
    contents: 'read',
    'pull-requests': 'read',
    statuses: 'read',
  });
  // Only the token's name is forwarded; nothing is inherited.
  assert.deepEqual(Object.keys(caller.secrets), ['DEPENDABOT_REBASE_TOKEN']);
  assert.equal(caller.with, undefined);
});

test('the rebase queue also runs hourly from main to retry a dropped request', async () => {
  const queue = parse(await readFile(queuePath, 'utf8'));
  assert.deepEqual(Object.keys(queue.on).sort(), [
    'schedule',
    'workflow_call',
    'workflow_dispatch',
  ]);
  assert.deepEqual(queue.on.schedule, [{ cron: '23 * * * *' }]);
  assert.deepEqual(Object.keys(queue.on.workflow_call), ['secrets']);
  assert.equal(queue.on.workflow_dispatch, null);
  assert.deepEqual(queue.permissions, {});
  assert.deepEqual(Object.keys(queue.jobs), [
    'next-dependabot',
    'rebase-dependabot',
  ]);
  // Disabled, or dispatched from another branch: nothing runs, not even a
  // runner. The Environment's main-only policy would refuse the token anyway.
  const next = queue.jobs['next-dependabot'];
  assert.equal(
    next.if,
    "vars.DEPENDABOT_REBASE_ENABLED == 'true' && github.ref == 'refs/heads/main'",
  );
  assert.equal(next.needs, undefined);
  for (const job of Object.values(queue.jobs)) {
    for (const step of job.steps.filter((s) =>
      s.uses?.startsWith('actions/checkout@'),
    )) {
      assert.equal(step.with.ref, '${{ github.workflow_sha }}');
      assert.equal(step.with['persist-credentials'], false);
    }
  }
  // The queue reuses exactly the action pins the other workflows already use.
  const others = (await readdir('.github/workflows'))
    .filter((file) => file !== 'dependabot-rebase-queue.yml')
    .map((file) => readFile(`.github/workflows/${file}`, 'utf8'));
  const pinned = (await Promise.all(others)).join('\n');
  for (const step of Object.values(queue.jobs).flatMap((job) => job.steps)) {
    if (!step.uses) continue;
    assert.match(step.uses, /^[\w-]+\/[\w-]+@[0-9a-f]{40}$/);
    assert.ok(pinned.includes(step.uses), step.uses);
  }
  // Selection reports a PR that keeps ignoring requests as a warning.
  const { script } = next.steps.find((step) => step.id === 'next').with;
  assert.match(script, /warn: core\.warning/);
});

test('only the rebase job holds the developer token, and only to post the command', async () => {
  const next = await queueJob('next-dependabot');
  assert.equal(next.environment, undefined);
  assert.deepEqual(next.permissions, {
    contents: 'read',
    'pull-requests': 'read',
    statuses: 'read',
  });
  assert.doesNotMatch(JSON.stringify(next), /secrets\./);

  const job = await queueJob('rebase-dependabot');
  assert.equal(job.needs, 'next-dependabot');
  assert.equal(job.if, "needs.next-dependabot.outputs.pr != ''");
  // The token is read once in all workflows, in a job that installs and runs
  // nothing but the pinned checkout and github-script actions. Preview only
  // forwards its name: an Environment secret is empty in a called workflow
  // unless the caller passes it.
  const reads = {};
  for (const file of await readdir('.github/workflows')) {
    const workflow = parse(await readFile(`.github/workflows/${file}`, 'utf8'));
    for (const [name, candidate] of Object.entries(workflow.jobs)) {
      if (JSON.stringify(candidate).includes('DEPENDABOT_REBASE_TOKEN')) {
        reads[`${file}:${name}`] = candidate;
      }
    }
  }
  assert.deepEqual(Object.keys(reads).sort(), [
    'dependabot-rebase-queue.yml:rebase-dependabot',
    'preview.yml:rebase-queue',
  ]);
  const caller = reads['preview.yml:rebase-queue'];
  assert.equal(caller.uses, './.github/workflows/dependabot-rebase-queue.yml');
  assert.equal(caller.steps, undefined);
  assert.deepEqual(caller.secrets, {
    DEPENDABOT_REBASE_TOKEN: '${{ secrets.DEPENDABOT_REBASE_TOKEN }}',
  });
  const queue = parse(
    await readFile('.github/workflows/dependabot-rebase-queue.yml', 'utf8'),
  );
  assert.deepEqual(queue.on.workflow_call.secrets, {
    DEPENDABOT_REBASE_TOKEN: { required: true },
  });
  assert.equal(JSON.stringify(job).match(/DEPENDABOT_REBASE_TOKEN/g).length, 1);
  assert.equal(job.steps.length, 3);
  assert.ok(job.steps.every((step) => step.run === undefined));
  assert.deepEqual(
    job.steps.map((step) => step.uses.split('@')[0]),
    ['actions/checkout', 'actions/github-script', 'actions/github-script'],
  );
  assert.equal(job.environment, 'dependabot-automerge');
  assert.equal(job.concurrency.group, 'dependabot-rebase-queue');
  assert.equal(job.concurrency['cancel-in-progress'], false);
  assert.deepEqual(job.permissions, {
    contents: 'read',
    'pull-requests': 'read',
  });
  const [, recheck, request] = job.steps;
  assert.doesNotMatch(JSON.stringify(recheck), /secrets\./);
  assert.equal(request.if, "steps.recheck.outputs.request == 'true'");
  assert.equal(
    request.with['github-token'],
    '${{ secrets.DEPENDABOT_REBASE_TOKEN }}',
  );

  const run = async (pullChange, comments = []) => {
    const core = recordingCore();
    await runScript(recheck.with.script, {
      env: { PR_NUMBER: '7', EXPECTED_SHA: sha, SINCE: at },
      github: {
        rest: {
          pulls: {
            get: async () => ({
              data: {
                state: 'open',
                user: author,
                head: { sha },
                ...pullChange,
              },
            }),
          },
          issues: {},
        },
        paginate: async () => comments,
      },
      core,
    });
    return core.outputs;
  };
  assert.deepEqual(await run({}), { request: 'true' });
  assert.deepEqual(await run({ state: 'closed' }), {});
  assert.deepEqual(await run({ head: { sha: head('b') } }), {});
  assert.deepEqual(await run({ user: { login: 'contributor' } }), {});
  assert.deepEqual(
    await run({}, [
      {
        body: rebaseCommand,
        created_at: new Date().toISOString(),
        author_association: 'OWNER',
      },
    ]),
    {},
  );

  const posted = [];
  await runScript(request.with.script, {
    env: { PR_NUMBER: '7' },
    github: {
      rest: {
        issues: { createComment: async (comment) => posted.push(comment) },
      },
    },
    core: recordingCore(),
  });
  assert.deepEqual(posted, [
    {
      owner: 'mtmarctoni',
      repo: 'chispaconcalma',
      issue_number: 7,
      body: '@dependabot rebase',
    },
  ]);
});

test('classification reads both lockfiles from GitHub in parent, head order', async () => {
  const subject = 'chore(deps-dev): bump @astrojs/check from 0.9.12 to 0.10.0';
  const files = [
    modifiedFile(
      'package.json',
      '@@ -27 +27 @@\n-    "@astrojs/check": "^0.9.12",\n+    "@astrojs/check": "^0.10.0",',
    ),
    modifiedFile(
      'pnpm-lock.yaml',
      "@@ -64,2 +64,2 @@\n-  '@astrojs/check@0.9.12':\n-    resolution: {integrity: sha512-old}\n+  '@astrojs/check@0.10.0':\n+    resolution: {integrity: sha512-new}",
    ),
  ];
  const parent = 'b'.repeat(40);
  const lockAt = {
    [parent]: pnpmLock('@astrojs/check', '0.9.12'),
    [sha]: pnpmLock('@astrojs/check', '0.10.0'),
  };
  const classify = (locks, commitChange = {}) =>
    classifyDependabotPull({
      github: {
        rest: {
          pulls: {
            get: async () => ({ data: { ...pull, changed_files: 2 } }),
          },
          repos: {
            getCommit: async () => ({
              data: { ...signedBump('', '', subject), files, ...commitChange },
            }),
            getContent: async ({ path, ref }) => {
              assert.equal(path, 'pnpm-lock.yaml');
              return {
                data: {
                  type: 'file',
                  encoding: 'base64',
                  content: Buffer.from(JSON.stringify(locks[ref])).toString(
                    'base64',
                  ),
                },
              };
            },
          },
        },
      },
      repo: {},
      repository,
      number: 1,
      sha,
    });
  const accepted = await classify(lockAt);
  assert.equal(accepted.subject, subject);
  assert.equal(accepted.workflowUpdate, false);
  // Swapped lockfiles describe a downgrade, which must be refused.
  const swapped = await classify({
    [parent]: lockAt[sha],
    [sha]: lockAt[parent],
  });
  assert.equal(swapped.subject, undefined);
  assert.match(swapped.reason, /pnpm-lock\.yaml changes more than/);
  // A commit without exactly one parent never qualifies.
  for (const parents of [undefined, [], [{ sha: parent }, { sha: parent }]]) {
    assert.equal((await classify(lockAt, { parents })).subject, undefined);
  }
});
