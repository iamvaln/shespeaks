// The test that guards (spec « Le test qui garde »): every team entry point asks authz.ts before it touches any data. Deny by default:
// every route.ts of src/app and every page, layout, route and 'use server' file of src/app/admin is read, except a short list of
// named exceptions (EXEMPT). Source analysis: the first `await` of each entry point (reading `params` / `searchParams` aside) must be
// the check, as a statement of the body itself, or a function of the same file that is itself guarded.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { PERMISSIONS } from '../src/lib/permissions.ts';

const walk = (d: string): string[] =>
  readdirSync(d).flatMap((n) => {
    const p = join(d, n);
    return statSync(p).isDirectory() ? walk(p) : /\.tsx?$/.test(n) ? [p] : [];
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

type Await = { what: string; top: boolean };
/** What each `await` of a body waits on (« gate( », « params », « Promise.all( »…), in order, and whether it is a statement of the body itself (not inside a block, a call or a bracket). */
function awaitsOf(body: string): Await[] {
  const out: Await[] = [];
  let depth = 0;
  let last = 0;
  for (const m of body.matchAll(/\bawait\s+\(*\s*([\w$.]+)\s*(\(?)/g)) {
    for (; last < m.index; last++) depth += '{(['.includes(body[last]) ? 1 : '})]'.includes(body[last]) ? -1 : 0;
    out.push({ what: m[1] + m[2], top: depth === 0 });
  }
  return out;
}
const isParams = (a: string) => /^(?:\w+\.)?(?:params|searchParams)$/.test(a);
/** A guard that answers null (gate, gateCandidate, currentMember): its result is kept and the very next statement stops on null. */
const checksNull = (body: string, callee: string) =>
  new RegExp(`\\b(?:const|let)\\s+(\\w+)\\s*=\\s*await\\s+${callee}\\([^;]*\\);\\s*if\\s*\\(\\s*!\\s*\\1\\s*\\)`).test(body);

type Rule = { guards: string[]; nullable?: string[]; entry: (f: Fn) => boolean; exempt?: string[]; authorise?: boolean };
/**
 * The entry points of a source that do not start with the check. `guards`: the calls that are the check; the first await of the body
 * (params aside) must be one, as a statement of the body itself. A function of the same file counts as a guard when it is itself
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
    if (first?.top && first.what.endsWith('(')) {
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
/** HTTP handlers exported in a form the reading above does not follow: `export const GET =`, `export function GET`, `export { h as GET }`, `export *`. */
function strayHandlers(src: string): string[] {
  const code = blank(src);
  const out: string[] = [];
  for (const m of code.matchAll(new RegExp(`\\bexport\\s+(const|let|var|function\\*?|class)\\s+(${METHODS.join('|')})\\b`, 'g'))) out.push(`${m[2]} (export ${m[1]}, not an async function declaration)`);
  for (const m of code.matchAll(/\bexport\s*(?:type\s*)?\{([^}]*)\}/g)) {
    for (const part of m[1].split(',')) {
      const name = part.trim().split(/\s+as\s+/).pop()!.trim();
      if (METHODS.includes(name)) out.push(`${name} (export { … }, not an async function declaration)`);
    }
  }
  if (/\bexport\s*\*/.test(code)) out.push('export * (handlers not readable)');
  return out;
}

/** A 'use server' file: the directive is its first statement (comments before it allowed). */
const isUseServerFile = (src: string) => /^['"]use server['"]/.test(src.replace(/^(?:\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*/, ''));

const ACTIONS: Rule = { guards: ['gate', 'gateCandidate'], nullable: ['gate', 'gateCandidate'], entry: (f) => f.exported, exempt: ['loginAction', 'verifyCodeAction', 'logoutAction'] }; // sign-in, code and sign-out: open without a session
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
  'src/app/api/cron/reminders/route.ts': 'the cron, with its own secret',
  'src/app/api/health/route.ts': 'the healthcheck',
  'src/app/reprendre/[token]/route.ts': 'old personal links: a redirect',
};

/** What is wrong with one file of src/app, by its path: deny by default for every route and every admin page, layout and action. */
function offences(path: string, src: string): string[] {
  if (EXEMPT[path]) return [];
  const admin = path.startsWith('src/app/admin/');
  if (admin && isUseServerFile(src)) {
    // a 'use server' file exports async functions and types only: nothing reachable escapes the reading
    const other = [...blank(src).matchAll(/^export\b(?!\s+async\s+function\b|\s+type\b|\s+interface\b)(.*)$/gm)].map((m) => `export${m[1]} (not an async function declaration)`);
    return [...unguarded(src, ACTIONS), ...other];
  }
  if (/(?:^|\/)route\.ts$/.test(path)) {
    const read = functionsOf(src).some(ROUTES.entry) ? [] : ['no exported async handler read'];
    return [...unguarded(src, ROUTES), ...strayHandlers(src), ...read];
  }
  if (admin && /(?:^|\/)(?:page|layout)\.tsx$/.test(path)) {
    const shape = /^export\s+default\s+async\s+function\s+\w+/m.test(blank(src)) ? [] : ['no `export default async function`'];
    return [...unguarded(src, path === PANEL_LAYOUT_PATH ? PANEL_LAYOUT : PAGES), ...shape];
  }
  return [];
}

const rel = (f: string) => f.split('\\').join('/');
const routes = walk('src/app').filter((f) => /(?:^|\/)route\.ts$/.test(rel(f))).map(rel);
const adminFiles = walk('src/app/admin').map(rel);

test('the exceptions exist and are few', () => {
  for (const p of Object.keys(EXEMPT)) assert.ok(existsSync(p), `${p}: listed as an exception but missing`);
  assert.ok(Object.keys(EXEMPT).length <= 20, 'the list of exceptions stays short');
});

test('every server action of the admin starts with the permission check', () => {
  const files = adminFiles.filter((f) => isUseServerFile(readFileSync(f, 'utf8')));
  assert.ok(files.includes('src/app/admin/actions.ts'), 'the admin actions file is found');
  for (const f of files) assert.deepEqual(offences(f, readFileSync(f, 'utf8')), [], f);
  // no inline server action anywhere else in the admin: it would escape the reading
  const inline = adminFiles.filter((f) => !files.includes(f) && /['"]use server['"]/.test(readFileSync(f, 'utf8')));
  assert.deepEqual(inline, [], 'files with an inline server action');
  // the two helpers are recognised as checks because they start with gate / gateCandidate and stop on null at once
  const fns = functionsOf(readFileSync('src/app/admin/actions.ts', 'utf8'));
  for (const h of ['onCandidate', 'allowed']) {
    const f = fns.find((x) => x.name === h);
    assert.ok(f && !f.exported, `${h} is a local helper`);
    assert.ok(['gate(', 'gateCandidate('].includes(awaitsOf(f!.body)[0].what), `${h} starts with gate or gateCandidate`);
  }
  assert.ok(fns.filter((f) => f.exported).length > 30, 'the actions are read');
});

test('every page and layout of the admin starts with the permission check', () => {
  const files = adminFiles.filter((f) => /(?:^|\/)(?:page|layout)\.tsx$/.test(f));
  assert.ok(files.length >= 10 && files.includes(PANEL_LAYOUT_PATH), 'the pages are found');
  for (const f of files) assert.deepEqual(offences(f, readFileSync(f, 'utf8')), [], f);
});

test('every API route checks the session and the permission, unless it is a named exception', () => {
  assert.ok(routes.length >= 20 && routes.includes('src/app/api/admin/talks/[id]/photos/route.ts'), 'the routes are found');
  for (const f of routes) assert.deepEqual(offences(f, readFileSync(f, 'utf8')), [], f);
  for (const f of adminFiles.filter((x) => x.endsWith('route.ts'))) assert.ok(routes.includes(f), `${f} is read`);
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
export async function loginAction(_: unknown, f: FormData) { await requestLogin(String(f.get('email'))); }
export async function okAction(f: FormData) {
  const id = Number(f.get('id')); // await run('…') in a comment is not code
  const s = \`\${'}'} await run(\` + "'";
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
export async function noAwaitAction() { return 1; }
export const arrowAction =
  async (f: FormData) => run('DELETE FROM candidates');
`;
  assert.ok(isUseServerFile(actions), 'a directive after a block comment is read');
  assert.deepEqual(offences('src/app/admin/fake-actions.ts', actions).sort(), [
    'bareGateAction', 'export const arrowAction = (not an async function declaration)', 'lateAction', 'lateNullAction', 'leakAction', 'nestedAction', 'noAwaitAction', 'sloppyAction', 'viaLeakAction',
  ]);
});

test('the analysis reports pages and layouts that skip the check', () => {
  const page = `export default async function Fiche({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const c = await getCandidate(Number(id));
  await pageGateCandidate('candidates.view', c.id);
}`;
  assert.deepEqual(offences('src/app/admin/(panel)/candidates/[id]/page.tsx', page), ['Fiche']);
  const good = page.replace('const c = await getCandidate(Number(id));\n', '');
  assert.deepEqual(offences('src/app/admin/(panel)/candidates/[id]/page.tsx', good), []);
  // a page outside (panel) is read too
  assert.deepEqual(offences('src/app/admin/export/page.tsx', page), ['Fiche']);
  // a page let in by currentMember() alone is refused: a session is not a permission
  const member = 'export default async function P() {\n  const m = await currentMember();\n  if (!m) redirect(\'/admin/login\');\n  return all(\'SELECT * FROM candidates\');\n}';
  assert.deepEqual(offences('src/app/admin/(panel)/export/page.tsx', member), ['P']);
  // the panel layout: currentMember() then a stop on null, at once
  assert.deepEqual(offences(PANEL_LAYOUT_PATH, member), []);
  assert.deepEqual(offences(PANEL_LAYOUT_PATH, member.replace("if (!m) redirect('/admin/login');", '')), ['P']);
  assert.deepEqual(offences(PANEL_LAYOUT_PATH, 'export default function L() { return null; }'), ['no `export default async function`']);
});

test('the analysis reports routes that skip the check, in any directory, in any export form', () => {
  const leak = "export async function GET() {\n  return Response.json(await all('SELECT * FROM candidates'));\n}";
  assert.deepEqual(offences('src/app/api/equipe/export/route.ts', leak), ['GET']);
  const signedIn = "export async function GET() {\n  const m = await currentMember();\n  if (!m) return new Response(null, { status: 404 });\n  return Response.json(await all('SELECT * FROM candidates'));\n}";
  assert.deepEqual(offences('src/app/api/equipe/export/route.ts', signedIn), ['GET (signed in, but no can / canCandidate)']);
  const allowed = signedIn.replace('if (!m)', "if (!m || !can(m, 'emails.view'))");
  assert.deepEqual(offences('src/app/api/equipe/export/route.ts', allowed), []);
  const route = `export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const id = Number((await ctx.params).id);
  const photo = await get('SELECT * FROM photos WHERE id=?', id);
  const m = await currentMember();
  if (!m || !(await canCandidate(m, 'candidates.view', photo.candidate_id))) return null;
}`;
  assert.deepEqual(offences('src/app/api/photos/[id]/route.ts', route), ['GET']);
  const forms = `export const dynamic = 'force-dynamic';
export const GET =
  async () => Response.json(await all('SELECT * FROM candidates'));
export function HEAD() { return new Response(null); }
async function handler() { return Response.json(await all('SELECT * FROM candidates')); }
export { handler as POST, handler as DELETE };
export * from './elsewhere';
`;
  assert.deepEqual(offences('src/app/api/equipe/export/route.ts', forms).sort(), [
    'DELETE (export { … }, not an async function declaration)', 'GET (export const, not an async function declaration)', 'HEAD (export function, not an async function declaration)',
    'POST (export { … }, not an async function declaration)', 'export * (handlers not readable)', 'no exported async handler read',
  ]);
  // the named exceptions only: the same leak in a candidate route is not this test's business, in a new one it is
  assert.deepEqual(offences('src/app/api/health/route.ts', leak), []);
  assert.deepEqual(offences('src/app/api/health/export/route.ts', leak), ['GET']);
});
