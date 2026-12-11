# Page « Confidentialité » — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A bilingual `/confidentialite` page, linked from every footer, the start of the interest form and the « marraine » question.

**Architecture:** Copy in `src/lib/i18n.ts` (`privacy` dict, fr typography applied by `typo()`), a server page like `/articles`, `SiteFooter` gains the link in the page's language.

**Tech Stack:** Next.js 15 App Router, TypeScript, `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-11-confidentialite-design.md`

## Global Constraints

- No assistant attribution in commits. Node 22 for tests.
- Contact `shespeaks@techiesconnect.org`; retention « 5 ans après ta dernière édition » / “5 years after your last edition”; backups « sous 8 semaines » / “within 8 weeks”; answer « sous 30 jours » / “within 30 days”; law « loi n° 2024/017 du 23 décembre 2024 ».

## Review Focus

1. `?lang=en` on `/confidentialite` gives the whole page (header, footer, text) in English.
2. The footer link exists on every public page, including the home page's own footer and the form's layout.
3. The form-start note links to the page without breaking the profile screen (keyboard, mobile width).

---

### Task 1: The copy

**Files:** Modify `src/lib/i18n.ts`, `src/lib/questions.ts` (T5 `help`). Test: `tests/proof-copy.test.ts`.

**Interfaces — Produces:** `DICT[l].privacy = { title, lead, updated, footer, formNote, formLink, sections: { h: string; p: string[] }[] }`; `DICT[l].home.nav.privacy`.

- [ ] Step 1: test `privacy copy: contact, retention, backups, law, in both languages` — both locales have 9 sections with non-empty `h` and `p`; the joined text contains `shespeaks@techiesconnect.org`, the retention, backup, 30-day and law strings of the Global Constraints; `footer` is « Confidentialité » / “Privacy”; T5 `help` is the spec's sentence in both languages.
- [ ] Step 2: run `npm test` — FAIL (`privacy` undefined).
- [ ] Step 3: write the copy.
- [ ] Step 4: `npm test` — PASS. Step 5: commit `Privacy: the copy, in French and English`.

### Task 2: The page and the links

**Files:** Create `src/app/(public)/confidentialite/page.tsx`; modify `src/components/SiteFooter.tsx` (optional `locale`, defaults to `getLocale()`), its callers that know the page language, `src/app/(public)/page.tsx` (`navLinks`), `src/components/Wizard.tsx` (note on the profile screen).

- [ ] Step 1: browser script: `/confidentialite` (fr) and `?lang=en` show title, 9 section headings, the contact as a `mailto:` link; footer link present on `/`, `/articles`, `/talks`, `/interet`, `/confidentialite`; the form's profile screen shows the note with a link to `/confidentialite`; the diag2 screen shows the T5 help. Run against the dev server — FAIL (404).
- [ ] Step 2: implement. Step 3: rerun — PASS; `npm test`, `tsc`. Step 4: commit `Privacy: the page, linked from the footers and the form`.
