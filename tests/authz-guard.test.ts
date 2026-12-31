// The test that guards (spec « Le test qui garde »): every team entry point asks authz.ts before it touches any data. Deny by default:
// every 'use server' file of src, every route of src/app, and every page, layout, template and default of src/app/admin, is read, except a
// short list of named exceptions (EXEMPT); every export must be a form the reading follows. Source analysis: the first `await` of each
// entry point (reading `params` / `searchParams` aside) must be the check, opening a statement of the body itself, or a call to a
// function of the same file that is itself guarded.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { PERMISSIONS } from '../src/lib/permissions.ts';

const walk = (d: string): string[] =>
  readdirSync(d).flatMap((n) => {
    const p = join(d, n);
    return statSync(p).isDirectory() ? walk(p) : /\.(?:[cm]?[jt]s|[jt]sx)$/.test(n) ? [p] : [];
  });

// ---- a small lexer: comments, string contents and regex literals become spaces (same length), so braces and `await` are code -----
function blank(src: string): string {
  const out = src.split('');
  const wipe = (from: number, to: number) => { for (let k = from; k < to; k++) if (out[k] !== '\n') out[k] = ' '; };
  const tpl: number[] = []; // brace depth at which each open `${` returns to its template text
  let depth = 0;
  let i = 0;
  const templateText = () => { // from just after ` or }, up to the closing ` or the next ${
    const start = i;
    while (i < src.length) {
      if (src[i] === '\\') { i += 2; continue; }
      if (src[i] === '`') { wipe(start, i); i++; return; }
      if (src[i] === '$' && src[i + 1] === '{') { wipe(start, i); i += 2; tpl.push(depth); depth++; return; }
      i++;
    }
    wipe(start, i);
  };
  while (i < src.length) {
    const c = src[i];
    let b = i - 1;
    while (b >= 0 && /\s/.test(out[b])) b--; // the last code character before this one (comments are already spaces)
    const prev = b < 0 ? '' : out[b];
    if (c === '/' && src[i + 1] === '/') { const e = src.indexOf('\n', i); const end = e < 0 ? src.length : e; wipe(i, end); i = end; continue; }
    if (c === '/' && src[i + 1] === '*') { const e = src.indexOf('*/', i + 2); const end = e < 0 ? src.length : e + 2; wipe(i, end); i = end; continue; }
    if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < src.length && src[j] !== c && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1;
      wipe(i + 1, j); i = j + 1; continue;
    }
    if (c === '`') { i++; templateText(); continue; }
    if (c === '/' && (prev === '' || '(,=:[!&|?{};'.includes(prev))) { // a regex literal
      let j = i + 1;
      let cls = false;
      while (j < src.length && src[j] !== '\n' && (cls || src[j] !== '/')) {
        if (src[j] === '\\') j++;
        else if (src[j] === '[') cls = true;
        else if (src[j] === ']') cls = false;
        j++;
      }
      wipe(i + 1, j); i = j + 1; continue;
    }
    if (c === '{') depth++;
    if (c === '}') {
      depth--;
      if (tpl.length && tpl[tpl.length - 1] === depth) { tpl.pop(); i++; templateText(); continue; }
    }
    i++;
  }
  return out.join('');
}

type Fn = { name: string; exported: boolean; body: string };
/** The top-level `async function`s of a source (exported, default-exported or local) and their bodies, read from the blanked code. */
function functionsOf(src: string): Fn[] {
  const code = blank(src);
  const fns: Fn[] = [];
  const re = /^(export\s+(?:default\s+)?)?async\s+function\s+(\w+)\s*\(/gm;
  for (let m; (m = re.exec(code)); ) {
    let i = m.index + m[0].length;
    for (let d = 1; d > 0; i++) d += code[i] === '(' ? 1 : code[i] === ')' ? -1 : 0; // the parameter list
    const stack: string[] = []; // the return type, if any: the body is the first { outside any <, (, [ or {
    for (; i < code.length; i++) {
      const c = code[i];
      if (c === '{' && !stack.length) break;
      if ('<([{'.includes(c)) stack.push(c);
      else if (c === '>' && code[i - 1] !== '=') stack.pop();
      else if (')]}'.includes(c)) stack.pop();
    }
    const start = i;
    let d = 0;
    for (; i < code.length; i++) {
      if (code[i] === '{') d++;
      if (code[i] === '}' && --d === 0) break;
    }
    fns.push({ name: m[2], exported: !!m[1], body: code.slice(start + 1, i) });
  }
  return fns;
}

type Await = { what: string; top: boolean; lead: string };
/**
 * What each `await` of a body waits on (« gate( », « params », « Promise.all( »…), in order; whether it sits in the body itself (not
 * inside a block, a call or a bracket); and `lead`, what comes before it in its statement (since the last `;` or `}` of the body).
 */
function awaitsOf(body: string): Await[] {
  const out: Await[] = [];
  let depth = 0;
  let last = 0;
  let start = 0; // where the current statement of the body began
  for (const m of body.matchAll(/\bawait\s+\(*\s*([\w$.]+)\s*(\(?)/g)) {
    for (; last < m.index; last++) {
      const c = body[last];
      depth += '{(['.includes(c) ? 1 : '})]'.includes(c) ? -1 : 0;
      if (depth === 0 && (c === ';' || c === '}')) start = last + 1;
    }
    out.push({ what: m[1] + m[2], top: depth === 0, lead: body.slice(start, m.index).trim() });
  }
  return out;
}
const isParams = (a: string) => /^(?:\w+\.)?(?:params|searchParams)$/.test(a);
/** The guard opens its statement: `await g(…)` or `const x = await g(…)`, never under a condition (`if (…) await`, `x && await`…). */
const startsStatement = (a: Await) => a.lead === '' || /^(?:const|let)\s+\w+\s*=$/.test(a.lead);
/** A guard that answers null (gate, gateCandidate, currentMember): its result is kept and the very next statement stops on null. */
const checksNull = (body: string, callee: string) =>
  new RegExp(`\\b(?:const|let)\\s+(\\w+)\\s*=\\s*await\\s+${callee}\\([^;]*\\);\\s*if\\s*\\(\\s*!\\s*\\1\\s*\\)`).test(body);

type Rule = { guards: string[]; nullable?: string[]; entry: (f: Fn) => boolean; exempt?: string[]; authorise?: boolean };
/**
 * The entry points of a source that do not start with the check. `guards`: the calls that are the check; the first await of the body
 * (params aside) must be one, opening a statement of the body itself. A function of the same file counts as a guard when it is itself
 * guarded (a helper like onCandidate, or another action it delegates to). `nullable`: guards that answer null, whose result must be
 * checked at once. `authorise`: a handler let in by currentMember() must also ask can() / canCandidate() (a session is not a right).
 */
function unguarded(src: string, rule: Rule): string[] {
  const fns = functionsOf(src);
  const byName = new Map(fns.map((f) => [f.name, f]));
  const memo = new Map<string, string | null>();
  /** The guard a function reaches through its first await, or null. */
  const guardOf = (f: Fn, seen: Set<string>): string | null => {
    if (memo.has(f.name)) return memo.get(f.name)!;
    if (seen.has(f.name)) return null;
    seen.add(f.name);
    const first = awaitsOf(f.body).find((a) => !isParams(a.what));
    let g: string | null = null;
    if (first?.top && startsStatement(first) && first.what.endsWith('(')) {
      const callee = first.what.slice(0, -1);
      if (rule.guards.includes(callee)) g = !(rule.nullable ?? []).includes(callee) || checksNull(f.body, callee) ? callee : null;
      else if (byName.has(callee)) g = guardOf(byName.get(callee)!, seen);
    }
    memo.set(f.name, g);
    return g;
  };
  return fns
    .filter((f) => rule.entry(f) && !(rule.exempt ?? []).includes(f.name))
    .flatMap((f) => {
      const g = guardOf(f, new Set());
      if (!g) return [f.name];
      if (rule.authorise && g === 'currentMember' && !/\b(?:can|canCandidate)\(/.test(f.body)) return [`${f.name} (signed in, but no can / canCandidate)`];
      return [];
    });
}

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];
type Kind = 'actions' | 'route' | 'page';
/** The export forms the reading follows, per kind of file; each must start its line. */
const EXPORT_FORMS: Record<Kind, RegExp[]> = {
  actions: [/^export\s+async\s+function\s+\w+\s*\(/],
  route: [new RegExp(`^export\\s+async\\s+function\\s+(?:${METHODS.join('|')})\\s*\\(`), /^export\s+const\s+(?:dynamic|revalidate|runtime|maxDuration|fetchCache|preferredRegion)\s*=/],
  // generateMetadata is not offered: it would read data before the page's gate (none of the admin pages uses it)
  page: [/^export\s+default\s+async\s+function\s+\w+\s*\(/, /^export\s+const\s+(?:dynamic|metadata|maxDuration)\s*=/],
};
const TYPE_EXPORT = /^export\s+(?:type|interface)\b/;
/** A line that goes on with the expression of the line before (no automatic semicolon in between, or a value that is not plain). */
const CONTINUES = /^(?:[,+\-*/%&|^?:.=<>!~([`]|(?:in|instanceof|as|satisfies)\b)/;
/**
 * Allowlist: every `export` of the code must be one of the forms of its kind, at the start of a line. A config constant holds one
 * plain value: no second declarator (`export const dynamic = 'x', POST = …`), no function.
 */
function badExports(src: string, kind: Kind): string[] {
  const code = blank(src);
  const bad: string[] = [];
  for (const m of code.matchAll(/\bexport\b/g)) {
    const at = m.index;
    const rest = code.slice(at);
    const head = /^export\s*(?:default\s+)?(?:async\s+)?(?:function\s*\*?\s*|const\s+|let\s+|var\s+|class\s+)?(?:\{[^}]*\}|\*|\w+)?/.exec(rest)![0];
    const show = head.replace(/\s+/g, ' ').trim();
    const lineStart = at === 0 || code[at - 1] === '\n';
    if (lineStart && TYPE_EXPORT.test(rest)) continue;
    const form = lineStart ? EXPORT_FORMS[kind].find((re) => re.test(rest)) : undefined;
    if (!form) { bad.push(`${show} (export form not read)`); continue; }
    if (/^export\s+const/.test(rest)) {
      // the value, up to the end of the statement: a ; outside any bracket, or a line break outside any bracket when the next line
      // does not go on with the expression (a leading comma, an operator, a bracket, `as`…)
      let i = rest.indexOf('=') + 1;
      let d = 0;
      let value = '';
      for (; i < rest.length; i++) {
        const c = rest[i];
        if (d === 0 && c === ';' && value.trim()) break;
        if (d === 0 && c === '\n' && value.trim() && !CONTINUES.test(rest.slice(i).trimStart())) break;
        d += '{(['.includes(c) ? 1 : '})]'.includes(c) ? -1 : 0;
        if (d === 0 && c === ',') { value = '\0'; break; }
        value += c;
      }
      if (value === '\0' || /=>|\bfunction\b|\basync\b|\bawait\b/.test(value)) bad.push(`${show} (a config export holds one plain value)`);
    }
  }
  return bad;
}

/** A 'use server' file: the directive is its first statement (comments before it allowed). */
const isUseServerFile = (src: string) => /^['"]use server['"]/.test(src.replace(/^(?:\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*/, ''));

const ACTIONS: Rule = { guards: ['gate', 'gateCandidate'], nullable: ['gate', 'gateCandidate'], entry: (f) => f.exported };
const ADMIN_ACTIONS_PATH = 'src/app/admin/actions.ts';
const CANDIDATE_ACTIONS_PATH = 'src/app/actions.ts';
/** The actions open by design, by file and by name: each name is open in its own file only, and must exist there. */
const OPEN_ACTIONS: Record<string, string[]> = {
  [ADMIN_ACTIONS_PATH]: ['loginAction', 'verifyCodeAction', 'logoutAction'], // sign-in, code and sign-out: open without a session
  [CANDIDATE_ACTIONS_PATH]: ['setLocaleAction'], // the language cookie, and her own row through her session (getCandidateFromSession)
};
const PAGES: Rule = { guards: ['pageGate', 'pageGateCandidate'], entry: (f) => f.exported };
const PANEL_LAYOUT: Rule = { guards: ['currentMember'], nullable: ['currentMember'], entry: (f) => f.exported }; // the frame: any member, the pages gate themselves
const ROUTES: Rule = { guards: ['currentMember', 'getCandidateFromSession'], entry: (f) => f.exported && METHODS.includes(f.name), authorise: true };

const PANEL_LAYOUT_PATH = 'src/app/admin/(panel)/layout.tsx';
/** The entry points open by design. Short, by name; each must exist, so the list cannot go stale. */
const EXEMPT: Record<string, string> = {
  'src/app/admin/layout.tsx': 'root of the admin: metadata and a wrapper, no data',
  'src/app/admin/login/page.tsx': 'the sign-in page',
  'src/app/admin/verify/route.ts': 'old sign-in links: a redirect, nothing read',
  'src/app/api/acces/route.ts': 'candidate sign-in: asks for a code',
  'src/app/api/acces/code/route.ts': 'candidate sign-in: the code',
  'src/app/api/acces/choisir/route.ts': 'candidate sign-in: choosing her dossier',
  'src/app/api/acces/sortir/route.ts': 'candidate sign-out',
  'src/app/api/diag/save/route.ts': 'the interest form (her session)',
  'src/app/api/diag/verify/route.ts': 'the interest form: the code that creates the dossier',
  'src/app/api/diag/consent/route.ts': 'the interest form (her session)',
  'src/app/api/diag/photo/route.ts': 'her photos (her session)',
  'src/app/api/diag/photo/sign/route.ts': 'her photos (her session)',
  'src/app/api/diag/photo/commit/route.ts': 'her photos (her session)',
  'src/app/api/espace/message/route.ts': 'her space (her session)',
  'src/app/api/espace/repondre/route.ts': 'her space (her session)',
  'src/app/api/espace/soumis/route.ts': 'her space (her session)',
  'src/app/api/desabonnement/route.ts': 'her « Ne plus recevoir ces emails » link (its signed token)',
  'src/app/api/cron/reminders/route.ts': 'the cron, with its own secret',
  'src/app/api/health/route.ts': 'the healthcheck',
  'src/app/reprendre/[token]/route.ts': 'old personal links: a redirect',
};

const ROUTE_FILE = /(?:^|\/)route\.(?:[cm]?[jt]s|[jt]sx)$/; // every extension walk() keeps
const ADMIN_PAGE_FILE = /(?:^|\/)(?:page|layout|template|default)\.(?:[cm]?[jt]s|[jt]sx)$/;

/**
 * What is wrong with one file of src, by its path. Deny by default: every 'use server' file of src, every route of src/app, and every
 * page, layout, template and default of src/app/admin is read; only EXEMPT escapes.
 */
function offences(path: string, src: string): string[] {
  if (EXEMPT[path]) return [];
  if (isUseServerFile(src)) {
    return [...unguarded(src, { ...ACTIONS, exempt: OPEN_ACTIONS[path] ?? [] }), ...badExports(src, 'actions')];
  }
  if (ROUTE_FILE.test(path)) {
    const read = functionsOf(src).some(ROUTES.entry) ? [] : ['no exported async handler read'];
    return [...unguarded(src, ROUTES), ...badExports(src, 'route'), ...read];
  }
  if (path.startsWith('src/app/admin/') && ADMIN_PAGE_FILE.test(path)) {
    const shape = /^export\s+default\s+async\s+function\s+\w+/m.test(blank(src)) ? [] : ['no `export default async function`'];
    return [...unguarded(src, path === PANEL_LAYOUT_PATH ? PANEL_LAYOUT : PAGES), ...badExports(src, 'page'), ...shape];
  }
  return [];
}

const rel = (f: string) => f.split('\\').join('/');
const srcFiles = walk('src').map(rel);
const appFiles = srcFiles.filter((f) => f.startsWith('src/app/'));
const adminFiles = appFiles.filter((f) => f.startsWith('src/app/admin/'));
const routes = appFiles.filter((f) => ROUTE_FILE.test(f));

test('the exceptions exist and are few', () => {
  for (const p of Object.keys(EXEMPT)) assert.ok(existsSync(p), `${p}: listed as an exception but missing`);
  assert.ok(Object.keys(EXEMPT).length <= 20, 'the list of exceptions stays short');
  for (const [p, names] of Object.entries(OPEN_ACTIONS)) {
    const exported = functionsOf(readFileSync(p, 'utf8')).filter((f) => f.exported).map((f) => f.name);
    for (const n of names) assert.ok(exported.includes(n), `${p}: open action ${n} is missing`);
  }
});

test('every server action starts with the permission check', () => {
  // every 'use server' file of src (not only src/app: a server action can live in any module)
  const files = srcFiles.filter((f) => isUseServerFile(readFileSync(f, 'utf8')));
  assert.ok(files.includes(ADMIN_ACTIONS_PATH) && files.includes(CANDIDATE_ACTIONS_PATH), 'the actions files are found');
  for (const f of files) assert.deepEqual(offences(f, readFileSync(f, 'utf8')), [], f);
  // no other 'use server' anywhere in src (an inline server action would escape the reading)
  const inline = srcFiles.filter((f) => !files.includes(f) && /['"]use server['"]/.test(readFileSync(f, 'utf8')));
  assert.deepEqual(inline, [], 'files with an inline server action');
  // the two helpers are recognised as checks because they start with gate / gateCandidate and stop on null at once
  const fns = functionsOf(readFileSync(ADMIN_ACTIONS_PATH, 'utf8'));
  for (const h of ['onCandidate', 'allowed']) {
    const f = fns.find((x) => x.name === h);
    assert.ok(f && !f.exported, `${h} is a local helper`);
    assert.ok(['gate(', 'gateCandidate('].includes(awaitsOf(f!.body)[0].what), `${h} starts with gate or gateCandidate`);
  }
  assert.ok(fns.filter((f) => f.exported).length > 30, 'the actions are read');
});

test('every page and layout of the admin starts with the permission check', () => {
  const files = adminFiles.filter((f) => ADMIN_PAGE_FILE.test(f));
  assert.ok(files.length >= 10 && files.includes(PANEL_LAYOUT_PATH), 'the pages are found');
  for (const f of files) assert.deepEqual(offences(f, readFileSync(f, 'utf8')), [], f);
});

test('every API route checks the session and the permission, unless it is a named exception', () => {
  assert.ok(routes.length >= 20 && routes.includes('src/app/api/admin/talks/[id]/photos/route.ts'), 'the routes are found');
  for (const f of routes) assert.deepEqual(offences(f, readFileSync(f, 'utf8')), [], f);
});

test('the old coarse guards are gone', () => {
  for (const f of walk('src')) {
    const s = readFileSync(f, 'utf8');
    assert.ok(!/\b(requireCoach|getSessionCoach)\b/.test(s), `${f}: requireCoach / getSessionCoach`);
  }
});

test('every permission is used in the app, and every permission used is in the list', () => {
  const app = walk('src/app').map((f) => readFileSync(f, 'utf8')).join('\n');
  for (const p of PERMISSIONS) assert.ok(app.includes(`'${p}'`), `${p} is used nowhere in src/app`);
  const used = [...walk('src').map((f) => readFileSync(f, 'utf8')).join('\n')
    .matchAll(/\b(?:gate|gateCandidate|pageGate|pageGateCandidate|can|canCandidate|scopeOf|onCandidate|allowed|reachOf)\(\s*(?:[\w.]+\s*,\s*)?'([^']+)'/g)].map((m) => m[1]);
  assert.ok(used.length > 40, 'the checks are read');
  assert.deepEqual([...new Set(used)].filter((p) => !(PERMISSIONS as readonly string[]).includes(p)), []);
});

// ---- the test checks itself: entry points without the check, written on purpose, are reported -------------------------------------
test('the analysis reports actions that skip the check', () => {
  const actions = `/* the admin's actions */
'use server';
async function onCandidate(p: Permission, id: number): Promise<Member> {
  const m = await gateCandidate(p, id);
  if (!m) return back('/admin/candidates', 'Candidate introuvable', true);
  return m;
}
async function sloppy(p: Permission) { return await gate(p); }
async function late(p: Permission) {
  const m = await gate(p);
  await run('DELETE FROM settings');
  if (!m) return back('/admin', 'Introuvable', true);
  return m;
}
export type Reply = { ok: boolean };
export async function loginAction(_: unknown, f: FormData) { await requestLogin(String(f.get('email'))); }
export async function okAction(f: FormData) {
  const id = Number(f.get('id')); // await run('…') in a comment is not code; export const x = 1 neither
  const s = \`\${'}'} await run(\` + "'export const";
  await onCandidate('candidates.view', id);
  await run('UPDATE candidates SET x=1 WHERE id=?', id);
}
export async function typedAction(f: FormData): Promise<{ ok: true } | { ok: false; msg: string }> {
  await onCandidate('candidates.view', 1);
  return { ok: true };
}
export async function leakAction(f: FormData) { await run('DELETE FROM candidates WHERE id=?', Number(f.get('id'))); }
export async function lateAction(f: FormData) {
  const c = await getCandidate(Number(f.get('id')));
  await onCandidate('candidates.view', c.id);
}
export async function viaAction(f: FormData) { await okAction(f); }
export async function viaLeakAction(f: FormData) { await leakAction(f); }
export async function sloppyAction() { await sloppy('settings.manage'); }
export async function lateNullAction() { await late('settings.manage'); }
export async function bareGateAction() { await gate('settings.manage'); await run('DELETE FROM settings'); }
export async function nestedAction(f: FormData) {
  if (f.has('x')) { await onCandidate('candidates.view', 1); }
  await run('DELETE FROM candidates');
}
export async function ifAction(f: FormData) {
  if (f.has('x')) await onCandidate('candidates.view', 1);
  await run('DELETE FROM candidates');
}
export async function andAction(f: FormData) {
  f.has('x') && await onCandidate('candidates.view', 1);
  await run('DELETE FROM candidates');
}
export async function ternaryAction(f: FormData) {
  f.has('x') ? await onCandidate('candidates.view', 1) : null;
  await run('DELETE FROM candidates');
}
export async function noAwaitAction() { return 1; }
export const arrowAction =
  async (f: FormData) => run('DELETE FROM candidates');
 export async function indentedAction() { await run('DELETE FROM candidates'); }
const k = 1; export async function inlineAction() { await run('DELETE FROM candidates'); }
`;
  assert.ok(isUseServerFile(actions), 'a directive after a block comment is read');
  assert.deepEqual(offences(ADMIN_ACTIONS_PATH, actions).sort(), [
    'andAction', 'bareGateAction', 'export async function indentedAction (export form not read)', 'export async function inlineAction (export form not read)',
    'export const arrowAction (export form not read)', 'ifAction', 'lateAction', 'lateNullAction', 'leakAction', 'nestedAction',
    'noAwaitAction', 'sloppyAction', 'ternaryAction', 'viaLeakAction',
  ]);
  // the open actions are open in the admin's actions file only: the same names elsewhere are read like any other
  const open = "'use server';\nexport async function loginAction() { await run('DELETE FROM candidates'); }\n";
  assert.deepEqual(offences(ADMIN_ACTIONS_PATH, open), []);
  assert.deepEqual(offences('src/app/admin/other-actions.ts', open), ['loginAction']);
  // a 'use server' file anywhere is read, not only in the admin
  assert.deepEqual(offences('src/app/(public)/equipe/actions.ts', open), ['loginAction']);
  assert.deepEqual(offences('src/lib/team-actions.ts', open), ['loginAction']);
  // the candidate's actions file: setLocaleAction is open there, any other action is read
  const candidate = readFileSync(CANDIDATE_ACTIONS_PATH, 'utf8');
  assert.deepEqual(offences(CANDIDATE_ACTIONS_PATH, candidate), []);
  assert.deepEqual(offences(CANDIDATE_ACTIONS_PATH, `${candidate}\nexport async function exportAction() { return all('SELECT * FROM candidates'); }\n`), ['exportAction']);
  assert.deepEqual(offences(ADMIN_ACTIONS_PATH, "'use server';\nexport async function setLocaleAction() { await run('DELETE FROM candidates'); }\n"), ['setLocaleAction']);
});

test('the analysis reports pages and layouts that skip the check', () => {
  const page = `export const dynamic = 'force-dynamic';
export const metadata = { title: 'Fiche candidate' };
export default async function Fiche({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const c = await getCandidate(Number(id));
  await pageGateCandidate('candidates.view', c.id);
}`;
  assert.deepEqual(offences('src/app/admin/(panel)/candidates/[id]/page.tsx', page), ['Fiche']);
  const good = page.replace('const c = await getCandidate(Number(id));\n', '');
  assert.deepEqual(offences('src/app/admin/(panel)/candidates/[id]/page.tsx', good), []);
  // a page outside (panel), a template or a .js page are read too
  for (const p of ['src/app/admin/export/page.tsx', 'src/app/admin/(panel)/template.tsx', 'src/app/admin/(panel)/export/page.js', 'src/app/admin/(panel)/export/page.jsx', 'src/app/admin/(panel)/default.mjs']) assert.deepEqual(offences(p, page), ['Fiche'], p);
  // the gate under a condition does not count
  const iffy = "export default async function P({ searchParams }: { searchParams: Promise<{ x?: string }> }) {\n  const s = await searchParams;\n  if (s.x) await pageGate('emails.view');\n  return all('SELECT * FROM email_log');\n}";
  assert.deepEqual(offences('src/app/admin/(panel)/emails/page.tsx', iffy), ['P']);
  // generateMetadata is not an export form the reading follows
  assert.deepEqual(offences('src/app/admin/(panel)/candidates/[id]/page.tsx', good + "\nexport async function generateMetadata() { return { title: (await getCandidate(1)).name }; }").sort(),
    ['export async function generateMetadata (export form not read)', 'generateMetadata']);
  // a page let in by currentMember() alone is refused: a session is not a permission
  const member = 'export default async function P() {\n  const m = await currentMember();\n  if (!m) redirect(\'/admin/login\');\n  return all(\'SELECT * FROM candidates\');\n}';
  assert.deepEqual(offences('src/app/admin/(panel)/export/page.tsx', member), ['P']);
  // the panel layout: currentMember() then a stop on null, at once
  assert.deepEqual(offences(PANEL_LAYOUT_PATH, member), []);
  assert.deepEqual(offences(PANEL_LAYOUT_PATH, member.replace("if (!m) redirect('/admin/login');", '')), ['P']);
  assert.deepEqual(offences(PANEL_LAYOUT_PATH, 'export default function L() { return null; }'), ['export default function L (export form not read)', 'no `export default async function`']);
});

test('the analysis reports routes that skip the check, in any directory, in any export form', () => {
  const leak = "export async function GET() {\n  return Response.json(await all('SELECT * FROM candidates'));\n}";
  assert.deepEqual(offences('src/app/api/equipe/export/route.ts', leak), ['GET']);
  for (const ext of ['js', 'jsx', 'mjs', 'cjs', 'tsx', 'mts', 'cts']) assert.deepEqual(offences(`src/app/api/equipe/export/route.${ext}`, leak), ['GET'], ext);
  const signedIn = "export const dynamic = 'force-dynamic';\nexport async function GET() {\n  const m = await currentMember();\n  if (!m) return new Response(null, { status: 404 });\n  return Response.json(await all('SELECT * FROM candidates'));\n}";
  assert.deepEqual(offences('src/app/api/equipe/export/route.ts', signedIn), ['GET (signed in, but no can / canCandidate)']);
  const allowed = signedIn.replace('if (!m)', "if (!m || !can(m, 'emails.view'))");
  assert.deepEqual(offences('src/app/api/equipe/export/route.ts', allowed), []);
  // a config constant without its semicolon ends at its line; a next line that goes on with it is read as part of the value
  assert.deepEqual(offences('src/app/api/equipe/export/route.ts', allowed.replace("'force-dynamic';", "'force-dynamic'")), []);
  for (const tail of ["\n  , POST = async () => Response.json(await all('SELECT * FROM candidates'))", "\n  || (() => all('SELECT * FROM candidates'))", '\n  , PUT = handler']) {
    assert.deepEqual(offences('src/app/api/equipe/export/route.ts', allowed.replace("'force-dynamic';", `'force-dynamic'${tail};`)), ['export const dynamic (a config export holds one plain value)'], tail);
  }
  const route = `export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const id = Number((await ctx.params).id);
  const photo = await get('SELECT * FROM photos WHERE id=?', id);
  const m = await currentMember();
  if (!m || !(await canCandidate(m, 'candidates.view', photo.candidate_id))) return null;
}`;
  assert.deepEqual(offences('src/app/api/photos/[id]/route.ts', route), ['GET']);
  const forms = `export const GET =
  async () => Response.json(await all('SELECT * FROM candidates'));
export function HEAD() { return new Response(null); }
async function handler() { return Response.json(await all('SELECT * FROM candidates')); }
export { handler as POST, handler as DELETE };
export * from './elsewhere';
export const dynamic = 'force-dynamic', PATCH = async () => handler();
export const { PUT } = handlers;
 export async function OPTIONS() { return handler(); }
const k = 1; export async function OPTIONS() { return handler(); }
`;
  assert.deepEqual(offences('src/app/api/equipe/export/route.ts', forms).sort(), [
    'export *', 'export async function OPTIONS', 'export async function OPTIONS', 'export const GET', 'export const dynamic', 'export const { PUT }',
    'export function HEAD', 'export { handler as POST, handler as DELETE }', 'no exported async handler read',
  ].map((x) => (x.startsWith('export') ? `${x} (${x === 'export const dynamic' ? 'a config export holds one plain value' : 'export form not read'})` : x)).sort());
  // the named exceptions only: the same leak in a candidate route is not this test's business, in a new one it is
  assert.deepEqual(offences('src/app/api/health/route.ts', leak), []);
  assert.deepEqual(offences('src/app/api/health/export/route.ts', leak), ['GET']);
});
