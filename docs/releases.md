# Preview, staging and production

Preview has passed live exact-SHA trials and the developer-approved merge gate
has migrated to `Validate` + `preview/e2e`. This cutover removes legacy PR Staging.
Checked-main Staging must remain disabled until this change is merged by the human
developer. Production remains disabled; these files do not authorize a launch.

Current provisioning evidence and blockers are recorded in
[`github-setup-status.md`](github-setup-status.md). The preview Environment now has
a verified main-only branch policy and both Cloudflare secret names configured.
Successful version uploads and deployed E2E are recorded there with exact run links.
Do not confuse those results with checked-main Staging or production activation.

## Two Workers, three stages

| Stage | Source | Worker / operation |
| --- | --- | --- |
| Preview | Successful Checks for a current same-repository PR, including drafts | Version upload to `chispaconcalma-staging`; no traffic shift |
| Staging | Successful Checks for the current merged `main` commit | Deploy to `chispaconcalma-staging` |
| Production | Published stable release tag approved by the developer | Deploy to `chispaconcalma` |

Preview returns a version-specific URL plus a mutable `pr-<number>` alias.
Deployed browser tests use the version-specific URL and assert `/deployment.json`.
Neither an alias nor the staging URL proves which revision is currently served.
Previews remain public and may remain reachable after closing a PR; never include
private data. Uploading previews must not change live staging traffic.

All builds are secret-free. Trusted workflow-revision tooling validates archive
provenance, size, paths and static contents before injecting trusted security headers.
Only the final CLI step receives Cloudflare deployment credentials. Each stage
runs deployed desktop/mobile tests on a fresh runner. Staging and production tests
receive only the shared site credentials, not Cloudflare credentials. PR Preview
tests remain secret-free.

## Rollout: do not remove the existing merge gate early

1. **PR A:** add Preview, checked-main Staging (disabled), and release/production
   automation (disabled). Keep `.github/workflows/staging.yml` and the live
   `Validate` + `staging/e2e` requirements unchanged.
2. **Developer provisioning:** configure the environments below. Verify draft PR
   previews, exact SHA, failed/rerun/stale checks, separate concurrent PR aliases,
   and unchanged staging traffic. During transition both Preview and legacy Staging
   must pass before saying a publication is ready for review.
3. **Explicitly approved live migration:** require `Validate` + `preview/e2e`
   instead of `Validate` + `staging/e2e`. Retain developer-only updates, strict
   up-to-date policy, resolved threads and no-bypass checks. Read settings back.
4. **PR B, only after that evidence:** remove the legacy PR Staging workflow and
   update `ops/github/main-checks.json`. After merging, enable checked-main Staging.
5. Activate release maintenance separately. Production stays disabled until its
   own explicit developer activation and launch-readiness review.

`ops/github/main-checks.json` now describes `Validate` + `preview/e2e`.
The live gate was separately migrated and read back on 2026-11-22; committing a
payload alone does not apply it to GitHub.
Do not run both legacy PR Staging and main Staging: they share live staging traffic
but use different concurrency groups. Keep `MAIN_STAGING_ENABLED` unset until PR B.

## Developer-only provisioning

Use main-only deployment branch policies (not “all protected branches”) for every
Environment. Keep all Cloudflare credentials and the release App key out of
repository-level secrets, since an owner-edited PR workflow could read those.

| Environment | Secrets | Variables / policy |
| --- | --- | --- |
| `preview` | `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` | Uses repository variable `PREVIEW_ACCOUNT_SUBDOMAIN` to validate uploaded URLs |
| `staging` | `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` | Environment `DEPLOY_URL`; repository `BASIC_AUTH_USERNAME` and `BASIC_AUTH_PASSWORD`; keep legacy repository `STAGING_URL` during transition |
| `release` | `RELEASE_APP_PRIVATE_KEY` | `RELEASE_APP_ID`; main-only access for release maintenance |
| `production` | `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` | Environment `DEPLOY_URL`; repository `BASIC_AUTH_USERNAME` and `BASIC_AUTH_PASSWORD`; required developer reviewer, prevent self-review where supported |

Use a nonproduction Cloudflare account for preview/staging and a separate production
account unless equivalent enforced isolation has been verified. A fixed Worker name
does not scope a stolen account token. Provision the staging Worker first with
workers.dev and version previews enabled; missing Workers fail rather than triggering
an automatic bootstrap deployment. The protected workflows accept only their exact
HTTPS `workers.dev` origins.

Production reviewer policy must be operable with the actual team: if preventing
self-review means the sole developer cannot approve a run they triggered, arrange a
separate authorized reviewer/operator; do not silently disable the safeguard.

### Prelaunch access

Staging uses `https://chispaconcalma-staging.mtmarctoni.workers.dev`. Production
uses `https://chispaconcalma.mtmarctoni.workers.dev` until the custom domain is
approved. Set the exact origin as `DEPLOY_URL` on each GitHub Environment. Keep
the Production route disabled in Cloudflare until the protected workflow deploys
the first approved release. That workflow enables its `workers.dev` route with
version previews disabled.

In GitHub Settings → Secrets and variables → Actions → Variables, set these
repository variables, shared by Staging and prelaunch Production:

- `BASIC_AUTH_USERNAME`: a nonempty username using letters, digits, `_` or `-`.
- `BASIC_AUTH_PASSWORD`: a nonempty password using letters, digits, `_` or `-`.
  No password-length policy is enforced. Longer random passwords are recommended.

These are a low-stakes shared access gate, not individual accounts. Repository
variables are not confidential or automatically masked in Actions logs, and can
be read by PR workflows. Never reuse these credentials for other services or use
this gate to protect sensitive data. Do not add environment-level variables with
the same names unless intentionally overriding the shared values.

The trusted deployment uploads both values as Worker secrets with the guarded
version, keeping credentials out of build artifacts. Missing or invalid values
stop deployment and the guarded Worker fails closed if either binding is missing
or invalid. To rotate credentials, update the repository variables and redeploy
each protected environment: editing a GitHub variable does not change a running
Worker or previously deployed versions. If an older protected version remains
reachable, it retains its old credentials.

Configure both repository variables before merging the protected workflow. Confirm the
next Staging run passed deployed E2E and that a signed-out request returns a Basic
challenge. Production’s deployment and browser-test jobs each use the protected
GitHub Environment and may require separate reviewer approvals. Verify before
changing production activation or routing.

The check uses the exact HTTPS origin for authenticated requests. Authenticated
browser traces, screenshots and report uploads are disabled. PR Preview aliases
and version URLs remain public, including previously uploaded versions. The shared
Staging URL becomes private on its first protected deploy.

Repository activation variables (unset means disabled):

- `MAIN_STAGING_ENABLED=true`: only after the legacy PR Staging workflow is removed.
- `RELEASE_AUTOMATION_ENABLED=true`: only after the release App and action allowlist trial.
- `PRODUCTION_DEPLOY_ENABLED=true`: only after explicit production activation approval.

The release App is installed on this repository only, with Contents, Pull requests
and Issues read/write (release labels), plus Metadata read. Tokens are repository
scoped and never passed to build/deploy workflows. Add pinned
`actions/create-github-app-token` and `googleapis/release-please-action` to the live
Actions allowlist before activation; committing workflow references is not approval.
The full `Validate` and preview gate apply to release PRs too; there is no special
metadata-only bypass.

### Dependabot automatic merges

Dependabot checks Python, pnpm and GitHub Actions weekly, with up to 10 open
version-update PRs per ecosystem. Major updates remain eligible for PRs.

The `merge-dependabot` job runs after successful Checks, version Preview E2E and
publication of the `preview/e2e` status. It considers open, non-draft, same-repo
Dependabot PRs targeting `main` with a single GitHub-verified Dependabot commit.
It reads the signed commit's standard `chore(deps): bump … from X.Y.Z to X.Y.Z`
subject, including `chore(deps-dev)` and security bumps. The diff must match one
of the following:

- Python: only the named pin in root `requirements.txt` changes.
- pnpm: the old and new root `pnpm-lock.yaml` must confirm the named transition.
  Other direct versions, lock settings and existing package metadata stay unchanged.
  Only packages in the affected dependency tree may be added or removed, and new
  packages must use registry integrity pins. If root `package.json` changes,
  only the named declaration changes.
- GitHub Actions: only SHA pins for the named action in workflow `uses:` lines
  change, with the same old and new refs across workflows.

Major, grouped, prerelease, unsigned and unrecognized bumps stay open for manual
review. GitHub receives the checked head SHA with the squash merge request and
enforces the current merge rules, including the up-to-date requirement.

#### Prerelease deployment tooling

`cf` and `@cloudflare/build-output-utils` are pinned to exact `1.0.0`
release candidates. `cf` uploads previews and deploys staging and production;
`build-output-utils` writes the Build Output those deploys use. No PR gate runs
the PR's copy of either: Checks never invokes them, and Preview installs and runs
the tooling from `main` by design. A broken candidate would first fail in the
staging deploy after merge, or in production.

Release candidates also break things between themselves. For example, `cf`
rc.6 rejects a `CLOUDFLARE_ACCOUNT_ID` that differs from the Build Output's
account, and `build-output-utils` rc.6 stopped applying `.assetsignore` in
`writeAssets` unless a filter is passed. `cf` also pins its own exact
`build-output-utils`, so bumping one alone installs two copies.

So `.github/dependabot.yml` ignores versions below `1.0.0` for both packages,
and the automatic merge gate keeps rejecting any prerelease subject. Dependabot
opens a PR again when stable `1.0.0` is published; that update is still manual.
`tests/unit/dependabot-config.test.mjs` requires one such rule for every exact
prerelease pin in `package.json`, and no rule for anything else.

To upgrade before `1.0.0`, the developer bumps both packages in one branch, with
`build-output-utils` set to the exact version the new `cf` depends on
(`pnpm view cf@<version> dependencies`). Read the release notes in between,
run `pnpm install`, `pnpm validate` and `pnpm staging:dry-run`, and confirm the
staging deploy after merge. When stable `1.0.0` is adopted, remove both ignore
rules in the same change.

A Dependabot PR that passes Checks and Preview E2E gets no "Ready for developer
review" comment while automatic merges are enabled. It is either merged, or the
`report-dependabot` job posts one comment that says why it stays open: the
classifier's reason, or GitHub's own refusal of the merge (for example a branch
that is behind `main`). A refused merge does not fail the run; unexpected merge
errors still do. After a rebase, the job comments again only when the reason
differs from its latest "Needs developer attention" comment on that PR.

Every merge puts the other Dependabot branches behind `main`, and Dependabot only
rebases on its own when there is a conflict. With `DEPENDABOT_REBASE_ENABLED=true`,
the **Dependabot rebase queue** workflow runs in three ways, always from `main`:
Preview calls it after the Checks of every Dependabot PR, whatever their result,
and after the Checks of every push to `main`; it runs on its own every hour (at
minute 23); and the developer can dispatch it from `main`. Its `next-dependabot`
job reruns the same eligibility gate on every open Dependabot PR and picks the
oldest eligible one that is behind `main`; `rebase-dependabot` comments
`@dependabot rebase` on it. The fresh head runs Checks and Preview again and
merges, which starts the next one.

The queue requests one rebase at a time. It waits while an eligible PR is up to
date and had commit or status activity in the last 30 minutes, or while a rebase
request from the last hour has not yet produced a new head. Only requests from
people with push access count, because Dependabot ignores everyone else. A PR is
only ever asked to rebase while it is behind `main`, so a merge that keeps being
refused for another reason cannot loop; it gets the `report-dependabot` comment
instead and stops holding the queue after 30 minutes. A PR that cannot be read
is skipped. Cancelling a run also stops its queue jobs.

Dependabot occasionally drops a request without any reaction. The hourly run
retries it: a request stops counting as pending after an hour, so a dropped one
is asked again within about two hours, even on a day without other activity. Running
more often would not retry sooner, because the request is still pending. When
nothing is eligible or a request is pending, the run ends after
`next-dependabot`, without touching the token. After three requests since the
PR's last commit without a rebase, the queue stops asking that PR, shows a
warning in the run and moves on to the next PR; rebase it by hand. All runs share
the `dependabot-rebase-queue` concurrency group, and the request step checks
again for a pending request, so two runs that pick the same PR post one comment.
GitHub disables scheduled workflows of a public repository after 60 days without
repository activity; re-enable it in the Actions tab if that happens.

Dependabot ignores commands from Apps and `github-actions[bot]`, so the comment is
posted with the developer's fine-grained personal access token. The workflow uses
it for that one fixed comment, in the last step of `rebase-dependabot`, a job
that installs nothing and runs only trusted code from `main`. The token itself
can do more if it leaks: with Pull requests write it can comment on, edit and
close any PR of this repository as the developer, including other Dependabot
commands. It cannot push or merge.

Preview runs trusted workflows from `main`, so it may pass without exercising a
replacement action pin. The live Actions policy allows GitHub-owned actions and
allowlists third-party actions by exact SHA. For a third-party update, the
developer first adds the new `owner/action@<40-character-sha>` entry to the live
Actions allowlist, then adds it to the repository variable
`DEPENDABOT_AUTOMERGE_ALLOWED_ACTION_REFS` (whitespace-separated entries). The job
requires that exact entry for action updates outside `actions/`. After approval,
a fresh Checks run can evaluate the update again.

After developer review and merge of the workflow:

1. Create a dedicated GitHub App installed on this repository only, with Contents
   read/write and Pull requests read. To support GitHub Actions updates, grant
   Workflows write; the job requests it only for eligible workflow-file updates.
   Add its integration to `main-update-authority`
   as a PR-only bypass actor. Read back both live rulesets and verify that
   `main-review-and-checks` enforces `Validate` and `preview/e2e`, requires branches
   to be up to date, and has an empty bypass list, matching the checked-in policy.
2. Create the `dependabot-automerge` Environment with a main-only deployment
   branch policy. Set its `DEPENDABOT_AUTOMERGE_APP_CLIENT_ID` variable and
   `DEPENDABOT_AUTOMERGE_APP_PRIVATE_KEY` secret. Allow the pinned
   `actions/create-github-app-token` action if needed.
3. Set the repository variable `DEPENDABOT_AUTOMERGE_ENABLED=true` to turn on the
   job. Verify an eligible merge for each ecosystem and confirm a major update stays
   open even after its required checks pass. Remove the variable to disable future
   runs and cancel any in-flight run if an immediate stop is needed. If `main`
   advances first, GitHub can reject the merge. The PR needs a rebase and fresh
   checks on its new SHA.

4. Optional rebase queue: create a fine-grained personal access token limited to
   this repository with Pull requests read/write (Metadata read is implied) and no
   other permission. Store it as the `DEPENDABOT_REBASE_TOKEN` secret of the
   `dependabot-automerge` Environment, then set the repository variable
   `DEPENDABOT_REBASE_ENABLED=true`. Rotate the token before it expires; an
   expired token fails `rebase-dependabot` visibly and merges nothing wrongly.
   Remove the variable to stop the queue, including its hourly run. The queue
   starts with the next Dependabot PR run, push to `main` or hourly run; to start
   it sooner, dispatch **Dependabot rebase queue** from `main`.

This job uses GitHub's SHA-conditional merge API after verification. The repository
auto-merge setting can stay disabled. For an existing PR, a fresh Checks run can
trigger verification if its head is current.

## Versions and releases

Release Please maintains a **draft** release PR containing package version, manifest
and changelog. A human reviews and marks it ready; only the developer may merge.
The initial configuration is `0.1.0`, with the reviewed foundation commit as history
boundary. No baseline tag or past release is fabricated.

- `feat:` minor; `fix:` and `perf:` patch; `!` / `BREAKING CHANGE:` major.
- These bump rules apply below 1.0 too.
- Internal-only `ci:`, `build:`, `docs:`, `test:`, `chore:` etc. do not independently
  create a release; they ride with the next visitor-facing change.
- Both squash and rebase merge are allowed. Prefer rebase for clean, intentionally
  grouped commits; squash experimental branches with fixups.
- With squash, the PR title must be a conventional commit with the correct type.
  With rebase, every retained commit counts toward Release Please's version bump;
  check all commit messages, not only the PR title. Keep internal tooling changes
  under `ci:`, `build:`, `docs:` or another non-release type.
- Do not edit Release Please's version, manifest or changelog in ordinary work.

Merging the release PR lets Release Please tag and publish that release. If production
is enabled, it calls **Deploy (production)** with the exact tag and expected SHA;
otherwise no production deployment occurs. Agents must not merge or create releases.
Ordinary main merges never directly deploy production.

## Retry and rollback

With explicit developer authorization, dispatch **Deploy (production)** from `main`
with an existing published `vX.Y.Z` tag. Use the same tag for a retry, an earlier tag
for rollback. The workflow rejects absent/draft/prerelease releases, malformed tags,
Git/GitHub commit disagreements, expected-SHA mismatches and commits outside main.
It rechecks the tag immediately before deployment.

The old release is built on a secret-free runner; current triggering-main deployment
policy, config, headers and tests govern publication. Current policy may reject an
old release: investigate rather than weaken it. A rollback rebuild is not a historical
artifact restore and does not restore old external configuration. No automatic rollback.

Deploy and E2E are serialized without cancelling running verification. GitHub can
supersede pending runs; avoid overlapping releases and report cancellation honestly.
Production E2E is blocking. If a test fails, the protected candidate stays deployed for authorized inspection.

## Evidence and launch boundary

### Prelaunch indexing policy

PR Previews are public and allow crawling so search engines can read
`noindex, nofollow` in the initial HTML and indexing directives in the response
headers. Protected Staging and Production origins return HTTP 401 with
`X-Robots-Tag: noindex, nofollow` to anonymous requests for pages and assets.
Authorized responses retain the HTML and HTTP directives and use `private, no-store`. Blocking crawlers with `Disallow: /` would prevent discovery of
those directives and can leave externally linked URLs eligible to appear in
search results. No sitemap is advertised before launch.

The wildcard `X-Robots-Tag` also covers non-HTML assets. Preview, staging and
future production deployments all retain these protections; a production build,
domain purchase or Worker provisioning must not enable indexing. There is no
indexing enable switch. Launch indexing requires a separately approved change
and verification that only `https://chispaconcalma.com` serves indexable content,
not Worker origins, version URLs or preview aliases.

Public `noindex` is not access control or an absolute exclusion guarantee.
Local Astro preview does not apply Cloudflare response headers; deployed E2E
must independently verify HTML, robots.txt and asset headers alongside the exact
deployment SHA.

Cloudflare replaces `X-Robots-Tag` with `noindex` on immutable version-preview
URLs. Deployed E2E requires HTTP `noindex` there for documents and assets, and
still requires `noindex, nofollow` in HTML. Live staging/production origins and
PR aliases retain the full HTTP `noindex, nofollow` requirement. Trusted header
injection always writes both directives; the exception only describes the
platform's version-preview response.

Preview runs trusted tooling and tests from `github.workflow_sha` on `main`,
against the PR's built assets. Test or harness fixes in a PR therefore affect
local Checks immediately but only affect Preview after developer review and
merge to main. Rerunning an older workflow revision does not apply a pending fix.

Local Playwright uses its own foreground Astro preview on port 4322 and refuses
to reuse an existing server. Keep `pnpm dev` on its usual port 4321; a busy test
port is an error, not a reason to test another checkout. `--ignore-lock` keeps
Astro from auto-backgrounding under agents on macOS or Linux. An explicit
`PLAYWRIGHT_BASE_URL` intentionally selects an external server and bypasses this
managed server; use the exact version URL and `EXPECTED_SHA` for deployed checks.

On macOS and Ubuntu/WSL, use Node from `.nvmrc`, pnpm from `packageManager`,
and ensure `python3` is on PATH for the archive/security unit tests. On
Ubuntu/WSL, install Chromium's system libraries with
`pnpm exec playwright install --with-deps chromium` before validation; a browser
download alone does not install those libraries.

### Prelaunch SEO metadata

`src/lib/seo.mjs` holds the intended canonical origin `https://chispaconcalma.com/`,
the homepage title and description, and a small Schema.org graph.
`src/components/Seo.astro` renders them into the initial HTML with Open Graph and
a text-only Twitter summary card. It also renders the unconditional
`noindex, nofollow`; the deployment headers are unchanged.

Canonical, Open Graph and structured-data URLs are fixed values and never use the
request host, query or fragment. They name the intended production identity; they
do not prove the domain is owned, the site is live, or that indexing is allowed.
A canonical tag is not a substitute for `noindex` on review URLs.

The graph describes only the website, the homepage and the person named on the
page, Yolanda Muñoz. It claims no organization, address, credentials, reviews or
ratings. No social image is advertised until an image and its rights are approved,
and no sitemap is generated. Sitemap, image rights, production-host enforcement,
redirects and edge 404 behavior remain separate prelaunch work.

Record the exact SHA, release tag where applicable, source Checks run, deployment
run, version/origin URL and deployed test result. Local builds/dry-runs, CI success,
upload/deploy success and deployed E2E success are different claims.

All environments remain noindex in HTML and HTTP headers. Removing production
noindex, canonical/SEO work, legal notices, asset rights, testimonial permission
and business-content confirmation require a separate launch task.
