// The test that guards (spec « Le test qui garde »): every team entry point asks authz.ts before it touches any data. A new server
// action, admin page, layout or team API route that skips the check turns this red. Source analysis: the first `await` of each entry
// point (reading `params` / `searchParams` aside) must be the check, or a function of the same file whose own first `await` is.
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

/** What each `await` of a body waits on: « gate( », « params », « Promise.all( »… in order. */
const awaitsOf = (body: string) => [...body.matchAll(/\bawait\s+\(*\s*([\w$.]+)\s*(\(?)/g)].map((m) => m[1] + m[2]);
const isParams = (a: string) => /^(?:\w+\.)?(?:params|searchParams)$/.test(a);
/** A gate()/gateCandidate() answers null on refusal: whoever calls it directly keeps the result and stops on null. */
const checksNull = (body: string, callee: string) => {
  const m = new RegExp(`\\b(?:const|let)\\s+(\\w+)\\s*=\\s*await\\s+${callee}\\(`).exec(body);
  return !!m && new RegExp(`if\\s*\\(\\s*!\\s*${m[1]}\\s*\\)`).test(body);
};

/**
 * The entry points of a source that do not start with the check. `guards`: the calls that are the check. A function of the same file
 * counts as a guard when its own first await is one (a helper like onCandidate, or another action it delegates to). `nullable`: the
 * guards that answer null instead of refusing, whose result must be checked. `entry`: which functions are entry points.
 */
function unguarded(src: string, opts: { guards: string[]; nullable?: string[]; entry: (f: Fn) => boolean; exempt?: string[] }): string[] {
  const fns = functionsOf(src);
  const byName = new Map(fns.map((f) => [f.name, f]));
  const memo = new Map<string, boolean>();
  const guarded = (f: Fn, seen: Set<string>): boolean => {
    if (memo.has(f.name)) return memo.get(f.name)!;
    if (seen.has(f.name)) return false;
    seen.add(f.name);
    const first = awaitsOf(f.body).find((a) => !isParams(a));
    let ok = false;
    if (first?.endsWith('(')) {
      const callee = first.slice(0, -1);
      if (opts.guards.includes(callee)) ok = !(opts.nullable ?? []).includes(callee) || checksNull(f.body, callee);
      else if (byName.has(callee)) ok = guarded(byName.get(callee)!, seen);
    }
    memo.set(f.name, ok);
    return ok;
  };
  const bad = fns.filter((f) => opts.entry(f) && !(opts.exempt ?? []).includes(f.name) && !guarded(f, new Set())).map((f) => f.name);
  // an entry point written in another form (export const x = async () => …) is not read above: it is refused as such
  for (const m of src.matchAll(/^export\s+(?:const|let|var)\s+(\w+)\s*=.*(?:async|=>)/gm)) bad.push(`${m[1]} (not an async function declaration)`);
  return bad;
}

const ACTIONS = { guards: ['gate', 'gateCandidate'], nullable: ['gate', 'gateCandidate'], entry: (f: Fn) => f.exported };
const PAGES = { guards: ['pageGate', 'pageGateCandidate', 'currentMember'], entry: (f: Fn) => f.exported };
const ROUTES = { guards: ['currentMember', 'getCandidateFromSession'], entry: (f: Fn) => f.exported && /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/.test(f.name) };
// sign-in, code and sign-out: the only actions open without a session
const OPEN_ACTIONS = ['loginAction', 'verifyCodeAction', 'logoutAction'];

const isUseServer = (f: string) => /^\s*(?:\/\/.*\n\s*)*['"]use server['"]/.test(readFileSync(f, 'utf8'));

test('every server action of the admin starts with the permission check', () => {
  const files = walk('src/app/admin').filter(isUseServer);
  assert.ok(files.includes(join('src/app/admin/actions.ts')), 'the admin actions file is found');
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    assert.deepEqual(unguarded(src, { ...ACTIONS, exempt: OPEN_ACTIONS }), [], `${f}: actions without a permission check first`);
    // a 'use server' file exports async functions and types only: nothing reachable escapes the reading above
    const other = [...src.matchAll(/^export\s+(?!async\s+function\b|type\b|interface\b)(.*)$/gm)].map((m) => m[1]);
    assert.deepEqual(other, [], `${f}: other exports`);
  }
  // the two helpers are recognised as checks because they start with gate / gateCandidate and stop on null
  const fns = functionsOf(readFileSync('src/app/admin/actions.ts', 'utf8'));
  for (const h of ['onCandidate', 'allowed']) {
    const f = fns.find((x) => x.name === h);
    assert.ok(f && !f.exported, `${h} is a local helper`);
    assert.ok(['gate(', 'gateCandidate('].includes(awaitsOf(f!.body)[0]), `${h} starts with gate or gateCandidate`);
  }
  assert.ok(fns.filter((f) => f.exported).length > 30, 'the actions are read');
});

test('every page and layout of the admin panel starts with the permission check', () => {
  const files = walk('src/app/admin/(panel)').filter((f) => /(?:^|\/)(page|layout)\.tsx$/.test(f));
  assert.ok(files.length >= 10, 'the pages are found');
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    assert.match(blank(src), /^export\s+default\s+async\s+function\s+\w+/m, `${f}: an async default export`);
    assert.deepEqual(unguarded(src, PAGES), [], `${f}: no check before the data`);
  }
});

test('every team API route starts with the session check', () => {
  const dirs = ['src/app/api/admin', 'src/app/api/photos', 'src/app/api/talk-photos', 'src/app/api/article-photos'];
  const files = dirs.flatMap((d) => (existsSync(d) ? walk(d) : [])).filter((f) => f.endsWith('route.ts'));
  assert.ok(files.length >= 5, 'the routes are found');
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    assert.ok(functionsOf(src).some(ROUTES.entry), `${f}: a handler is read`);
    assert.deepEqual(unguarded(src, ROUTES), [], `${f}: no check before the data`);
  }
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
test('the analysis reports actions, pages and routes that skip the check', () => {
  const actions = `'use server';
async function onCandidate(p: Permission, id: number): Promise<Member> {
  const m = await gateCandidate(p, id);
  if (!m) return back('/admin/candidates', 'Candidate introuvable', true);
  return m;
}
async function sloppy(p: Permission) { return await gate(p); }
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
export async function bareGateAction() { await gate('settings.manage'); await run('DELETE FROM settings'); }
export async function noAwaitAction() { return 1; }
export const arrowAction = async (f: FormData) => run('DELETE FROM candidates');
`;
  assert.deepEqual(unguarded(actions, { ...ACTIONS, exempt: OPEN_ACTIONS }).sort(), [
    'arrowAction (not an async function declaration)', 'bareGateAction', 'lateAction', 'leakAction', 'noAwaitAction', 'sloppyAction', 'viaLeakAction',
  ]);

  const page = `export default async function Fiche({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const c = await getCandidate(Number(id));
  await pageGateCandidate('candidates.view', c.id);
}`;
  assert.deepEqual(unguarded(page, PAGES), ['Fiche']);
  assert.deepEqual(unguarded(page.replace('const c = await getCandidate(Number(id));\n', ''), PAGES), []);

  const route = `export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const id = Number((await ctx.params).id);
  const photo = await get('SELECT * FROM photos WHERE id=?', id);
  const m = await currentMember();
}
export async function POST(req: NextRequest) {
  const m = await currentMember();
}`;
  assert.deepEqual(unguarded(route, ROUTES), ['GET']);
});
