import assert from 'node:assert/strict';
import { test } from 'node:test';
import { wantsPreviewComment } from '../../scripts/deployment/review-notice.mjs';

const owner = 'mtmarctoni';

test('PRs by any other person always mention the developer', () => {
  for (const login of ['yolanda', 'a-future-owner']) {
    for (const passed of [true, false]) {
      const author = { login, type: 'User' };
      assert.equal(wantsPreviewComment({ author, owner, passed }), true);
    }
  }
});

test('the developer is never mentioned on their own PRs', () => {
  for (const login of ['mtmarctoni', 'MtMarcToni']) {
    for (const passed of [true, false]) {
      const author = { login, type: 'User' };
      assert.equal(wantsPreviewComment({ author, owner, passed }), false);
    }
  }
});

test('bot PRs mention the developer only when their preview failed', () => {
  for (const login of ['dependabot[bot]', 'github-actions[bot]']) {
    const author = { login, type: 'Bot' };
    assert.equal(wantsPreviewComment({ author, owner, passed: true }), false);
    assert.equal(wantsPreviewComment({ author, owner, passed: false }), true);
  }
});

test('an unknown author still mentions the developer', () => {
  assert.equal(
    wantsPreviewComment({ author: null, owner, passed: true }),
    true,
  );
});
