import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { HOME_MAX } from '../src/lib/talks.ts';
import { t } from '../src/lib/i18n.ts';

const voices = fs.readFileSync('src/components/Voices.tsx', 'utf8');
const slider = fs.readFileSync('src/components/VoicesSlider.tsx', 'utf8');
const css = fs.readFileSync('src/app/(public)/landing.css', 'utf8');

test('home voices: room for every talk of an edition (the first one had six), not three', () => {
  assert.ok(HOME_MAX >= 6, `HOME_MAX = ${HOME_MAX}`);
});

test('home voices: a slider that scrolls sideways, card by card, never on its own', () => {
  assert.match(voices, /<VoicesSlider\b/);
  assert.match(slider, /^'use client';/);
  assert.match(css, /\.lp-voices-list\s*\{[^}]*overflow-x:\s*auto/);
  assert.match(css, /\.lp-voices-list\s*\{[^}]*scroll-snap-type:\s*x mandatory/);
  assert.match(css, /\.lp-voice\s*\{[^}]*scroll-snap-align:\s*start/);
  assert.ok(!/setInterval|setTimeout/.test(slider), 'no autoplay');
});

test('home voices: previous and next buttons are labelled in both languages', () => {
  for (const l of ['fr', 'en'] as const) {
    const d = t(l).home.voices;
    assert.ok(d.prev && d.next && d.prev !== d.next, l);
  }
  assert.match(slider, /aria-label=\{prev\}/);
  assert.match(slider, /aria-label=\{next\}/);
});
