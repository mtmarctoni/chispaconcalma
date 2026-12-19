const dependabot = 'dependabot[bot]';
const versionPart = '(0|[1-9][0-9]*)';
const release = `${versionPart}\\.${versionPart}\\.${versionPart}`;
// Python packages such as idna publish two-part versions (3.21). Only the
// requirements.txt pin accepts them; npm and action versions always have three.
const pipRelease = `${versionPart}\\.${versionPart}(?:\\.${versionPart})?`;

export function isCurrentDependabotPull(pull, repository, sha) {
  return (
    pull.state === 'open' &&
    pull.draft === false &&
    pull.user?.login === dependabot &&
    pull.commits === 1 &&
    pull.base?.ref === 'main' &&
    pull.base.repo?.full_name === repository &&
    pull.head?.repo?.full_name === repository &&
    pull.head.sha === sha &&
    /^[0-9a-f]{40}$/.test(sha)
  );
}

const deploymentTools = new Set(['cf', '@cloudflare/build-output-utils']);

export function eligibleBumpSubject(
  commit,
  sha,
  allowedActionRefs = '',
  locks,
) {
  if (
    commit.sha !== sha ||
    commit.author?.login !== dependabot ||
    commit.commit?.verification?.verified !== true ||
    commit.parents?.length !== 1 ||
    !commit.files?.length
  ) {
    return null;
  }

  const bump = signedBump(commit);
  if (!bump?.minorOrPatch) return null;
  const { subject, name, oldPrefix, newPrefix } = bump;
  const from = bump.from.join('.');
  const to = bump.to.join('.');
  const pipOnly = bump.from.length < 3 || bump.to.length < 3;
  const files = new Map();
  for (const file of commit.files) {
    if (file.status !== 'modified' || !file.patch || files.has(file.filename))
      return null;
    const removed = [...file.patch.matchAll(/^-(.*)$/gm)].map(
      (line) => line[1],
    );
    const added = [...file.patch.matchAll(/^\+(.*)$/gm)].map((line) => line[1]);
    if (removed.length !== file.deletions || added.length !== file.additions)
      return null;
    files.set(file.filename, { patch: file.patch, removed, added });
  }

  if (files.size === 1 && files.has('requirements.txt')) {
    const { removed, added } = files.get('requirements.txt');
    return !oldPrefix &&
      !newPrefix &&
      /^[\w.-]+$/.test(name) &&
      removed.length === 1 &&
      added.length === 1 &&
      removed[0] === `${name}==${from}` &&
      added[0] === `${name}==${to}`
      ? subject
      : null;
  }
  if (pipOnly) return null;
  if (files.has('pnpm-lock.yaml')) {
    return !deploymentTools.has(name) &&
      !oldPrefix &&
      !newPrefix &&
      isPnpmBump(files, name, from, to, locks)
      ? subject
      : null;
  }
  return isWorkflowBump(files, name, from, to, allowedActionRefs)
    ? subject
    : null;
}

// Reads the PR head from GitHub and applies the full eligibility gate.
// Returns { subject, workflowUpdate, committedAt } or { reason }.
export async function classifyDependabotPull({
  github,
  repo,
  repository,
  number,
  sha,
  allowedActionRefs,
}) {
  const { data: pull } = await github.rest.pulls.get({
    ...repo,
    pull_number: number,
  });
  if (!isCurrentDependabotPull(pull, repository, sha)) {
    return {
      reason:
        'this is not an open, single-commit Dependabot PR to main at the checked commit',
    };
  }
  const { data: commit } = await github.rest.repos.getCommit({
    ...repo,
    ref: sha,
  });
  if (commit.files?.length !== pull.changed_files)
    return { reason: 'GitHub returned an incomplete file list for the commit' };
  let locks;
  if (
    commit.parents?.length === 1 &&
    commit.files.some((file) => file.filename === 'pnpm-lock.yaml')
  ) {
    const { parse } = await import('yaml');
    locks = await Promise.all(
      [commit.parents[0].sha, sha].map(async (ref) => {
        const { data } = await github.rest.repos.getContent({
          ...repo,
          path: 'pnpm-lock.yaml',
          ref,
        });
        if (data.type !== 'file' || data.encoding !== 'base64') return null;
        return parse(Buffer.from(data.content, 'base64').toString('utf8'));
      }),
    );
  }
  const subject = eligibleBumpSubject(commit, sha, allowedActionRefs, locks);
  if (!subject) return { reason: bumpRejectionReason(commit, sha) };
  return {
    subject,
    workflowUpdate: commit.files[0].filename.startsWith('.github/workflows/'),
    committedAt: commit.commit.committer?.date,
  };
}

export const rebaseCommand = '@dependabot rebase';
const rebaseRequestLifetime = 60 * 60 * 1000;
// Checks plus Preview take about ten minutes. An up-to-date PR that has been
// quiet for longer is not on its way to a merge and must not hold the queue.
const inFlightWindow = 30 * 60 * 1000;
// Dependabot sometimes drops a request, so the scheduled queue asks again after
// an hour. A head that ignored this many requests needs the developer instead,
// so a PR that Dependabot refuses to rebase is not asked every hour forever.
export const maxRebaseRequests = 3;

// Dependabot ignores the command from anyone without push access, so on a
// public repository an outsider's copy of it must not count.
async function rebaseRequestTimes({ github, repo, number }) {
  const comments = await github.paginate(github.rest.issues.listComments, {
    ...repo,
    issue_number: number,
    per_page: 100,
  });
  return comments
    .filter(
      (comment) =>
        ['OWNER', 'MEMBER', 'COLLABORATOR'].includes(
          comment.author_association,
        ) && comment.body?.trim() === rebaseCommand,
    )
    .map((comment) => Date.parse(comment.created_at));
}

function isPending(times, since, now) {
  const after = Math.max(Date.parse(since) || 0, now - rebaseRequestLifetime);
  return times.some((time) => time > after);
}

// A request counts as pending while Dependabot has not pushed a new head since,
// and for at most an hour, so a lost request cannot block the queue forever.
export async function hasPendingRebaseRequest({
  github,
  repo,
  number,
  since,
  now = Date.now(),
}) {
  return isPending(
    await rebaseRequestTimes({ github, repo, number }),
    since,
    now,
  );
}

const attentionHeading = '**Needs developer attention**';
const workflowBot = 'github-actions[bot]';
const attentionMarker = /<!-- dependabot-attention: (\S+) -->/;

// The reason travels in a hidden comment, so matching does not depend on the
// visible prose. URI encoding keeps "-->" in a reason from closing it early.
export function attentionComment({ mention, why, details }) {
  const marker = `<!-- dependabot-attention: ${encodeURIComponent(why)} -->`;
  return `${marker}\n@${mention} ${attentionHeading}\n\n${why}\n\n${details}`;
}

// Comments posted before the marker existed carry the reason on the line after
// the heading.
function attentionReason(body = '') {
  const marked = attentionMarker.exec(body);
  if (marked) {
    try {
      return decodeURIComponent(marked[1]);
    } catch {
      return null;
    }
  }
  const [, after] = body.split(`${attentionHeading}\n\n`);
  return after?.split('\n')[0] ?? null;
}

// Every Dependabot rebase runs the pipeline again on a new head. The comment is
// worth posting only when its reason differs from the latest one the workflow
// already posted; comments from anyone else do not count.
export async function isNewAttentionReason({ github, repo, number, why }) {
  const comments = await github.paginate(github.rest.issues.listComments, {
    ...repo,
    issue_number: number,
    per_page: 100,
  });
  const latest = comments
    .filter(
      (comment) =>
        comment.user?.login === workflowBot &&
        comment.body?.includes(attentionHeading),
    )
    .at(-1);
  return !latest || attentionReason(latest.body) !== why;
}

// Picks the oldest eligible Dependabot PR that is behind main, or null while
// another eligible PR is already on its way to a merge. One PR at a time keeps
// each rebase valid: every merge puts all other branches behind again.
export async function nextRebaseCandidate({
  github,
  repo,
  repository,
  allowedActionRefs,
  now = Date.now(),
  warn = () => {},
}) {
  const pulls = await github.paginate(github.rest.pulls.list, {
    ...repo,
    state: 'open',
    base: 'main',
    sort: 'created',
    direction: 'asc',
    per_page: 100,
  });
  let candidate = null;
  for (const listed of pulls) {
    if (listed.user?.login !== dependabot) continue;
    const { number } = listed;
    const { sha } = listed.head;
    let result;
    try {
      result = await classifyDependabotPull({
        github,
        repo,
        repository,
        number,
        sha,
        allowedActionRefs,
      });
    } catch {
      // One unreadable PR must not stop the queue for the others.
      continue;
    }
    if (!result.subject) continue;
    const { data: comparison } =
      await github.rest.repos.compareCommitsWithBasehead({
        ...repo,
        basehead: `main...${sha}`,
      });
    if (comparison.behind_by === 0) {
      // Up to date: its own checks will merge it, unless they failed or it has
      // been waiting too long, e.g. after a refused merge or a cancelled run.
      const { data: status } = await github.rest.repos.getCombinedStatusForRef({
        ...repo,
        ref: sha,
      });
      const lastActivity = Math.max(
        Date.parse(result.committedAt) || 0,
        ...(status.statuses ?? []).map(
          (entry) => Date.parse(entry.updated_at) || 0,
        ),
      );
      if (status.state !== 'failure' && now - lastActivity < inFlightWindow)
        return null;
      continue;
    }
    const since = result.committedAt;
    const times = await rebaseRequestTimes({ github, repo, number });
    if (isPending(times, since, now)) return null;
    const ignored = times.filter((time) => time > (Date.parse(since) || 0));
    if (ignored.length >= maxRebaseRequests) {
      warn(
        `PR #${number} ignored ${ignored.length} rebase requests since its last commit; rebase it by hand.`,
      );
      continue;
    }
    candidate ??= { number, sha, since };
  }
  return candidate;
}

// Use the signed commit subject, since a PR title or body can be edited.
function signedBump(commit) {
  const subject = commit.commit.message.split('\n', 1)[0];
  const match = subject.match(
    new RegExp(
      `^chore\\(deps(?:-dev)?\\): (?:\\[[Ss]ecurity\\] )?[Bb]ump (@?[a-zA-Z0-9._/-]+) from (v?)${pipRelease} to (v?)${pipRelease}$`,
    ),
  );
  if (!match) return null;
  const [, name, oldPrefix, oldMajor, oldMinor, oldPatch, newPrefix] = match;
  const [newMajor, newMinor, newPatch] = match.slice(7);
  // A missing patch counts as 0 when comparing, so 3.21 to 3.21.0 is no update.
  const patch = (part) => BigInt(part ?? 0);
  return {
    subject,
    name,
    oldPrefix,
    newPrefix,
    from: [oldMajor, oldMinor, oldPatch].filter((part) => part !== undefined),
    to: [newMajor, newMinor, newPatch].filter((part) => part !== undefined),
    minorOrPatch:
      oldMajor === newMajor &&
      (BigInt(newMinor) > BigInt(oldMinor) ||
        (newMinor === oldMinor && patch(newPatch) > patch(oldPatch))),
  };
}

// Explains a refusal to the developer. It never grants eligibility: call it
// only after eligibleBumpSubject has returned null.
export function bumpRejectionReason(commit, sha) {
  if (commit.sha !== sha) return 'the checked commit is no longer the PR head';
  if (commit.author?.login !== dependabot)
    return 'the head commit was not authored by Dependabot';
  if (commit.commit?.verification?.verified !== true)
    return 'the head commit has no verified signature, so the branch was probably edited or rebased by someone else';
  const bump = signedBump(commit);
  if (!bump)
    return 'the commit subject is not a single "bump NAME from X.Y.Z to X.Y.Z"; grouped, prerelease and SHA-only updates stay manual';
  if (!bump.minorOrPatch)
    return `${bump.from.join('.')} to ${bump.to.join('.')} is a major or non-forward change`;
  if (
    (bump.from.length < 3 || bump.to.length < 3) &&
    commit.files?.some((file) => file.filename !== 'requirements.txt')
  )
    return 'a two-part version is accepted only in requirements.txt; npm and action updates need X.Y.Z';
  // Quoted as code: a scoped name such as @types/node must not become a mention.
  const name = `\`${bump.name}\``;
  if (commit.files?.some((file) => file.filename === 'pnpm-lock.yaml')) {
    if (deploymentTools.has(bump.name))
      return `updating ${name} requires a staging dry run and developer review`;
    return `the manifest or pnpm-lock.yaml changes more than ${name} and its own dependency tree`;
  }
  return `the diff changes more than the ${name} version pin, or uses an action ref that is not approved`;
}

function isPnpmBump(files, name, from, to, locks) {
  if (!/^(@[\w.-]+\/)?[\w.-]+$/.test(name)) return false;
  if (files.size > 1 && !(files.size === 2 && files.has('package.json')))
    return false;

  const manifest = files.get('package.json');
  if (!manifest) return matchesPnpmLockBump(locks, name, from, to);
  if (manifest.removed.length !== 1 || manifest.added.length !== 1)
    return false;

  // Dependabot can raise the range floor from a version older than the old lock pin.
  const declaration = new RegExp(
    `^(\\s+"${RegExp.escape(name)}": ")([~^]?)(${release})(",?)$`,
  );
  const current = manifest.removed[0].match(declaration);
  return (
    current?.[4] === from.split('.')[0] &&
    manifest.added[0] === `${current[1]}${current[2]}${to}${current[7]}` &&
    matchesPnpmLockBump(locks, name, from, to, {
      from: `${current[2]}${current[3]}`,
      to: `${current[2]}${to}`,
    })
  );
}

function isWorkflowBump(files, name, from, to, allowedActionRefs) {
  if (!/^[\w.-]+\/[\w.-]+(?:\/[\w.-]+)*$/.test(name)) return false;

  const pin = new RegExp(
    `^(\\s+(?:-\\s+)?uses:\\s+${RegExp.escape(name)}@)([0-9a-f]{40})(?:\\s+#\\s+v?([\\d.]+))?\\s*$`,
  );
  const matchesVersion = (comment, version) =>
    comment === undefined ||
    version === comment ||
    version.startsWith(`${comment}.`);
  let oldRef;
  let newRef;
  for (const [filename, { patch, removed, added }] of files) {
    if (!/^\.github\/workflows\/[\w.-]+\.ya?ml$/.test(filename)) return false;
    if (!removed.length || removed.length !== added.length) return false;

    // Match replacements in place, so a deletion and an insertion elsewhere
    // cannot be mistaken for a pin update.
    let replacements = 0;
    for (const [, deletions, additions] of patch.matchAll(
      /((?:^-.*\n)+)((?:^\+.*(?:\n|$))+)/gm,
    )) {
      const before = deletions.trimEnd().split('\n');
      const after = additions.trimEnd().split('\n');
      if (before.length !== after.length) return false;
      for (const [index, line] of before.entries()) {
        const oldPin = line.slice(1).match(pin);
        const newPin = after[index].slice(1).match(pin);
        if (!oldPin || !newPin || oldPin[1] !== newPin[1]) return false;
        if (
          !matchesVersion(oldPin[3], from) ||
          !matchesVersion(newPin[3], to) ||
          oldPin[2] === newPin[2]
        )
          return false;
        oldRef ??= oldPin[2];
        newRef ??= newPin[2];
        if (oldPin[2] !== oldRef || newPin[2] !== newRef) return false;
        replacements += 1;
      }
    }
    if (replacements !== removed.length) return false;
  }
  // GitHub's Actions policy allows first-party actions. Other refs need
  // explicit approval because the candidate pin may never run in PR checks.
  return (
    name.startsWith('actions/') ||
    allowedActionRefs.split(/\s+/).includes(`${name}@${newRef}`)
  );
}
import { matchesPnpmLockBump } from './dependabot-pnpm-lock.mjs';
