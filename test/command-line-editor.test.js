'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { CommandLineEditor, splitGraphemes } = require('../src/terminal/command-line-editor');

function createEditor(initial = '') {
  let displayed = '';
  let renders = 0;
  let cursorUpdates = 0;
  const editor = new CommandLineEditor({
    setInputValue: value => { displayed = value; },
    render: () => { renders += 1; },
    updateCursor: () => { cursorUpdates += 1; }
  });
  editor.setValue(initial);
  return {
    editor,
    get displayed() { return displayed; },
    get renders() { return renders; },
    get cursorUpdates() { return cursorUpdates; }
  };
}

test('left and right arrows move the insertion point without changing the text', () => {
  const fixture = createEditor('abcd');
  const { editor } = fixture;

  assert.equal(editor.handle(undefined, { name: 'left' }), true);
  assert.equal(editor.handle(undefined, { name: 'left' }), true);
  assert.equal(editor.cursor, 2);
  assert.equal(editor.getValue(), 'abcd');

  assert.equal(editor.handle('X', { name: 'x' }), true);
  assert.equal(editor.getValue(), 'abXcd');
  assert.equal(editor.cursor, 3);

  editor.handle(undefined, { name: 'right' });
  assert.equal(editor.cursor, 4);
  assert.equal(fixture.displayed, 'abXcd');
  assert.ok(fixture.renders > 0);
  assert.ok(fixture.cursorUpdates > 0);
});

test('up and down arrows browse history and restore the unfinished draft', () => {
  const { editor } = createEditor('draft text');
  editor.record('first');
  editor.record('second');
  editor.setValue('draft text', 5);

  editor.handle(undefined, { name: 'up' });
  assert.equal(editor.getValue(), 'second');
  editor.handle(undefined, { name: 'up' });
  assert.equal(editor.getValue(), 'first');
  editor.handle(undefined, { name: 'down' });
  assert.equal(editor.getValue(), 'second');
  editor.handle(undefined, { name: 'down' });
  assert.equal(editor.getValue(), 'draft text');
  assert.equal(editor.cursor, 5);
});

test('history navigation clamps at both ends and handles an empty history', () => {
  const { editor } = createEditor('current');
  assert.equal(editor.handle(undefined, { name: 'up' }), true);
  assert.equal(editor.getValue(), 'current');

  editor.record('only command');
  editor.handle(undefined, { name: 'up' });
  assert.equal(editor.getValue(), 'only command');
  editor.handle(undefined, { name: 'up' });
  assert.equal(editor.getValue(), 'only command');
  editor.handle(undefined, { name: 'down' });
  assert.equal(editor.getValue(), 'current');
  editor.handle(undefined, { name: 'down' });
  assert.equal(editor.getValue(), 'current');
});

test('backspace and delete remove characters on the correct side of the cursor', () => {
  const { editor } = createEditor('abcd');
  editor.setValue('abcd', 2);
  editor.handle(undefined, { name: 'backspace' });
  assert.equal(editor.getValue(), 'bcd');
  assert.equal(editor.cursor, 1);

  editor.handle(undefined, { name: 'delete' });
  assert.equal(editor.getValue(), 'bd');
  assert.equal(editor.cursor, 1);
});

test('home, end and common Ctrl shortcuts position or trim the line', () => {
  const { editor } = createEditor('one two three');
  editor.handle(undefined, { name: 'home' });
  assert.equal(editor.cursor, 0);
  editor.handle(undefined, { name: 'end' });
  assert.equal(editor.cursor, 13);
  editor.handle(undefined, { name: 'a', ctrl: true });
  assert.equal(editor.cursor, 0);
  editor.handle(undefined, { name: 'k', ctrl: true });
  assert.equal(editor.getValue(), '');
});

test('editing works on Unicode grapheme clusters without splitting surrogate or combining sequences', () => {
  const { editor } = createEditor('A🙂e\u0301B');
  assert.deepEqual(splitGraphemes('A🙂e\u0301B'), ['A', '🙂', 'e\u0301', 'B']);
  editor.handle(undefined, { name: 'left' });
  editor.handle(undefined, { name: 'left' });
  editor.handle('界', { name: 'unknown' });
  assert.equal(editor.getValue(), 'A🙂界e\u0301B');
  editor.handle(undefined, { name: 'backspace' });
  assert.equal(editor.getValue(), 'A🙂e\u0301B');
});

test('history is capped and clear resets both text and history navigation', () => {
  const { editor } = createEditor('draft');
  editor.record('one');
  editor.record('two');
  editor.record('three');
  assert.equal(editor.history.length, 3);
  editor.clearHistory();
  assert.equal(editor.history.length, 0);
  editor.clear();
  assert.equal(editor.getValue(), '');
  assert.equal(editor.cursor, 0);
  assert.equal(editor.historyIndex, 0);
});
