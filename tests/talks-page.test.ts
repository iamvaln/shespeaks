import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const page = fs.readFileSync('src/app/(public)/talks/page.tsx', 'utf8');
const css = fs.readFileSync('src/app/(public)/talks/talks.css', 'utf8');

test('talks list: one grid for every talk, not one row per event (a lone talk would leave the row empty)', () => {
  assert.equal(page.match(/className="tk-cards"/g)?.length, 1);
  assert.ok(!/tk-group/.test(page), 'no per-event section');
  assert.ok(!/tk-group/.test(css), 'no per-event style left');
});

test('talks list: each card names its event and date', () => {
  assert.match(page, /className="tk-card-event"[^>]*>\{x\.event\.name\}/);
  assert.match(page, /fmtDate\(x\.event\.date, locale\)/);
  assert.match(css, /\.tk-card-event\s*\{/);
});
