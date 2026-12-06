// Decides whether a PR's preview result is posted as a comment that mentions
// the developer (the repository owner).
//
// - PRs from other people (the site owner, future owners) always get it: that
//   comment is how the developer learns a PR is ready for review.
// - The developer's own PRs never do: the preview/e2e commit status shows it.
// - Bot PRs (Dependabot, release-please) get it only when the preview failed.
//   A failed preview never reaches report-dependabot, so this is its only alert;
//   a passing one is merged or explained by the Dependabot jobs instead.
export function wantsPreviewComment({ author, owner, passed }) {
  if (author?.type === 'Bot') return !passed;
  return author?.login?.toLowerCase() !== owner.toLowerCase();
}
