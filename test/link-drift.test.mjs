// The agent link block is duplicated in chess.html and yatzy.html; it must stay identical.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CHESS_PATH, YATZY_PATH } from './pages.mjs';

const START = '// ===== AGENT LINK (shared: keep identical in chess.html and yatzy.html) =====';
const END = '// ===== END AGENT LINK =====';

const count = (text, needle) => text.split(needle).length - 1;

// The lines from START to END, each with the marker line's indentation removed.
function block(path) {
  const text = readFileSync(path, 'utf8');
  assert.equal(count(text, START), 1, `${path}: start marker`);
  assert.equal(count(text, END), 1, `${path}: end marker`);
  const lines = text.slice(text.indexOf(START), text.indexOf(END) + END.length).split('\n');
  const lineStart = text.lastIndexOf('\n', text.indexOf(START)) + 1;
  const indent = text.slice(lineStart, text.indexOf(START));
  assert.match(indent, /^ *$/);
  return lines.map((l, i) => (i === 0 || !indent ? l : l.startsWith(indent) ? l.slice(indent.length) : l)).join('\n');
}

test('the agent link block is identical in chess.html and yatzy.html', () => {
  assert.equal(block(YATZY_PATH), block(CHESS_PATH));
});

test('the shared block names no page-specific identifier', () => {
  const shared = block(CHESS_PATH);
  for (const word of ['chessAgent', 'yatzyAgent', 'app.', 'currentSeatNo']) {
    assert.equal(shared.includes(word), false, word);
  }
});
