// The watcher's one review issue. The repository is public, so anyone can open
// an issue with the same title: only one the workflow opened itself may be edited.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { ISSUE_LABEL, ISSUE_TITLE, ownIssue } from "../../scripts/tax-watch/core.mjs";

const bot = { login: "github-actions[bot]", type: "Bot" };
const issue = (number: number, over: Record<string, unknown> = {}) => ({ number, state: "open", title: ISSUE_TITLE, user: bot, labels: [{ name: ISSUE_LABEL }], ...over });

test("only an open issue by the workflow's own account, with its label and title, is updated", () => {
  assert.equal(ownIssue([issue(7)]), 7);
  for (const over of [
    { user: { login: "outsider", type: "User" } }, { user: { login: "github-actions[bot]", type: "User" } }, { user: { login: "github-actions", type: "User" } }, { user: { login: "other[bot]", type: "Bot" } }, { user: null },
    { labels: [] }, { labels: [{ name: "bug" }] }, { title: `${ISSUE_TITLE}!` }, { state: "closed" }, { pull_request: {} },
  ]) assert.equal(ownIssue([issue(7, over)]), null, JSON.stringify(over));
  assert.equal(ownIssue([issue(3, { user: { login: "outsider", type: "User" } }), issue(9), issue(12)]), 9, "the oldest of its own");
  assert.equal(ownIssue([]), null);
  assert.throws(() => ownIssue({ message: "Bad credentials" }), /list of issues/);
});

test("the workflow pins every action to a commit and never looks an issue up by title", () => {
  const yml = readFileSync(new URL("../../.github/workflows/tax-watch.yml", import.meta.url), "utf8");
  const uses = [...yml.matchAll(/uses: (\S+)(.*)/g)];
  assert.equal(uses.length, 3);
  for (const [, action, note] of uses) assert.match(action + note, /^actions\/[a-z-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/);
  assert.doesNotMatch(yml, /in:title|gh issue list/);
  assert.ok(yml.includes(`labels=${ISSUE_LABEL}&`));
});
