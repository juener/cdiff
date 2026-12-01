import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addHook, HookEntry, hasHook, hookCommandFor, HOOK_MATCHER, removeHook } from '../hookSettings';

const command = hookCommandFor('/home/me/.claude/hooks/cdiff-pre-edit.js');
const otherHook: HookEntry = {
  matcher: 'Bash',
  hooks: [{ type: 'command', command: 'echo other' }],
};
test('adds the entry to empty settings', () => {
  const next = addHook({}, command);
  assert.deepStrictEqual(next, {
    hooks: {
      PreToolUse: [{ matcher: HOOK_MATCHER, hooks: [{ type: 'command', command }] }],
    },
  });
});

test('keeps unrelated settings and other hooks', () => {
  const before = { model: 'opus', hooks: { PreToolUse: [otherHook], Stop: [{ hooks: [] }] } };
  const next = addHook(before, command);
  assert.equal(next.model, 'opus');
  assert.deepStrictEqual(next.hooks?.Stop, [{ hooks: [] }]);
  assert.deepStrictEqual(next.hooks?.PreToolUse?.[0], otherHook);
  assert.equal(next.hooks?.PreToolUse?.length, 2);
});

test('installing twice does not duplicate the entry', () => {
  const once = addHook({ hooks: { PreToolUse: [otherHook] } }, command);
  const twice = addHook(once, command);
  assert.deepStrictEqual(twice, once);
  assert.equal(twice.hooks?.PreToolUse?.length, 2);
});

test('a new script path replaces the old cdiff entry', () => {
  const old = addHook({}, hookCommandFor('/old/cdiff-pre-edit.js'));
  const updated = addHook(old, hookCommandFor('/new/cdiff-pre-edit.js'));
  assert.equal(updated.hooks?.PreToolUse?.length, 1);
  assert.equal(updated.hooks?.PreToolUse?.[0].hooks?.[0].command, 'node "/new/cdiff-pre-edit.js"');
});

test('does not modify the object it was given', () => {
  const before = { hooks: { PreToolUse: [otherHook] } };
  const snapshot = JSON.stringify(before);
  addHook(before, command);
  removeHook(before);
  assert.equal(JSON.stringify(before), snapshot);
});

test('the path is quoted so folders with spaces work', () => {
  assert.equal(hookCommandFor('/home/me/My Stuff/x.js'), 'node "/home/me/My Stuff/x.js"');
});

test('removing the entry keeps other hooks', () => {
  const installed = addHook({ hooks: { PreToolUse: [otherHook] } }, command);
  assert.deepStrictEqual(removeHook(installed), { hooks: { PreToolUse: [otherHook] } });
});

test('removing the only entry removes the empty keys', () => {
  const installed = addHook({ model: 'opus' }, command);
  assert.deepStrictEqual(removeHook(installed), { model: 'opus' });
});

test('removing when nothing is installed changes nothing', () => {
  const before = { hooks: { PreToolUse: [otherHook] } };
  assert.deepStrictEqual(removeHook(before), before);
});

test('hasHook finds only cdiff entries', () => {
  assert.equal(hasHook({}), false);
  assert.equal(hasHook({ hooks: { PreToolUse: [otherHook] } }), false);
  assert.equal(hasHook(addHook({}, command)), true);
});
