// End-to-end API smoke test of the candidate journey (all four branches).
// Usage: BASE=http://localhost:3000 node scripts/smoke.mjs
// Against a local dev server, start it with the outside providers blanked: `next dev` also loads .env, and an empty variable wins
// over it, so no email leaves, no photo goes to Supabase and no model is called:
//   RESEND_API_KEY= SUPABASE_URL= SUPABASE_SERVICE_ROLE_KEY= ANTHROPIC_API_KEY= OPENAI_API_KEY= \
//     DATABASE_URL=<local db> SESSION_SECRET=<secret> APP_URL=http://localhost:3005 npx next dev -p 3005
//   BASE=http://localhost:3005 SESSION_SECRET=<same secret> DATABASE_URL=<same db> node scripts/smoke.mjs
// Precondition: the form must offer the event 'douala' (a dated event still ahead) and applications must not be closed (no past interest deadline).
import crypto from 'node:crypto';
const BASE = process.env.BASE || 'http://localhost:3000';
let failures = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}`); if (!cond) failures++; };

// Starting the form is limited per address and per mailbox, counted in the database: every client of this run gets its own
// address (sent as x-forwarded-for: the proxy appends it, so it is the client address the limits see) and its own mailbox, so re-running the test never meets the limits of the last run.
const RUN = crypto.randomBytes(3).toString('hex');
const randomIp = () => `198.51.${crypto.randomInt(0, 256)}.${crypto.randomInt(1, 255)}`;

class Client {
  jar = {};
  ip = randomIp();
  async post(path, body) {
    const r = await fetch(BASE + path, { method: 'POST', headers: { 'content-type': 'application/json', cookie: this.cookie(), 'x-forwarded-for': this.ip }, body: JSON.stringify(body), redirect: 'manual' });
    this.store(r);
    return { status: r.status, json: await r.json().catch(() => null), retryAfter: r.headers.get('retry-after') };
  }
  async get(path) {
    const r = await fetch(BASE + path, { headers: { cookie: this.cookie() }, redirect: 'manual' });
    this.store(r);
    return { status: r.status, text: await r.text(), location: r.headers.get('location') };
  }
  store(r) { for (const c of r.headers.getSetCookie?.() ?? []) { const [kv] = c.split(';'); const [k, v] = kv.split('='); this.jar[k] = v; } }
  cookie() { return Object.entries(this.jar).map(([k, v]) => `${k}=${v}`).join('; '); }
  save(screen, values) { return this.post('/api/diag/save', { screen, values }); }
  /**
   * Starts the form the way a visitor does: « Ton profil » asks for a code (nothing exists yet), the code typed creates the dossier and
   * opens the session. Anything but `code_needed` (errors, closed, limits) is returned as it came. The code travels by email, so one of
   * our own is planted (hash of 123456, the formula of login-codes.ts); without SESSION_SECRET and DATABASE_URL a dev server's `devCode` is used.
   */
  async start(values) {
    const asked = await this.save('profile', values);
    if (asked.json?.fatal !== 'code_needed') return asked;
    const code = (await plantCode(values.P4)) ?? asked.json.devCode;
    if (!code) { ok(false, 'the form code step needs SESSION_SECRET and DATABASE_URL (or a dev server that returns devCode)'); process.exit(1); }
    return this.post('/api/diag/verify', { email: values.P4, code });
  }
}

// loaded lazily: the rest of the smoke needs no package. A failed import is a FAIL when the variables are set.
let sqlPromise = null;
const getSql = () => {
  if (!process.env.SESSION_SECRET || !process.env.DATABASE_URL) return null;
  return (sqlPromise ??= import('postgres').then((m) => m.default(process.env.DATABASE_URL, { max: 2, onnotice: () => {} })).catch((e) => { ok(false, `the postgres package loads (${e.message})`); process.exit(1); }));
};
/** Plants the code 123456 on the live code of an address: waits for the row the API issued first (issuing voids every unused code of the mailbox). */
async function plantCode(email, purpose = 'candidate') {
  const sql = await getSql();
  if (!sql) return null;
  const mailbox = email.toLowerCase(); // the smoke's addresses carry no +tag or dots, so the app's mailboxKey leaves them as they are
  let issued = false;
  for (let k = 0; k < 40 && !issued; k++) {
    issued = (await sql`select 1 from login_codes where purpose = ${purpose} and mailbox = ${mailbox} and used_at is null`).length > 0;
    if (!issued) await new Promise((r) => setTimeout(r, 250));
  }
  const hash = crypto.createHmac('sha256', process.env.SESSION_SECRET).update(`${purpose}:${mailbox}:123456`).digest('hex');
  // the row the API issued carries the pending answers: it is the one whose hash is replaced (a row of our own would carry none)
  await sql`update login_codes set code_hash = ${hash} where purpose = ${purpose} and mailbox = ${mailbox} and used_at is null`;
  return '123456';
}

// the candidate session cookie: ss_session (next dev), __Host-ss_session (production build)
const SESSION_COOKIES = ['ss_session', '__Host-ss_session'];
const hasSession = (c) => SESSION_COOKIES.some((k) => c.jar[k]);

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
async function photo(c) {
  const fd = new FormData();
  fd.append('file', new Blob([PNG], { type: 'image/png' }), 'p.png');
  const r = await fetch(BASE + '/api/diag/photo', { method: 'POST', body: fd, headers: { cookie: c.cookie() } });
  return { status: r.status, json: await r.json() };
}

const profile = (n, extra = {}) => ({ P1: n, P2: 'douala', P3: '+237 612 345 678', P4: `${n.toLowerCase().replace(/\W/g, '')}${RUN}@example.com`, P6: 'développeuse mobile', P7: '1-3', ...extra });
const diag1 = { D1: 'premiere', D2: 2, D3: ['legitime', 'trac'] };
const diag2 = (b) => ({ D4: 'atelier', P5: 'fr', D5: '1-2', D6: b, T5: 'non' });

async function run(branch, name, branchScreens, finalExtra) {
  const c = new Client();
  let r = await c.save('profile', {});
  ok(r.status === 422 && r.json.errors.P1 === 'required', `${branch}: empty profile rejected`);
  r = await c.save('diag1', diag1);
  ok(r.status === 409, `${branch}: cannot skip profile`);
  r = await c.start(profile(name));
  if (!r.json?.ok && (r.json?.fatal === 'closed' || r.json?.errors?.P2)) { console.error(`smoke: the form refuses the event 'douala' (${r.json.fatal ?? 'not offered: P2 ' + r.json.errors.P2}). It must be a dated event still ahead, with applications open: see the precondition in the header of this script.`); process.exit(2); }
  ok(r.json?.ok && r.json.next === 'diag1' && hasSession(c), `${branch}: profile sent, code typed, dossier created and session cookie set`);
  r = await c.save('diag1', diag1); ok(r.json?.next === 'diag2', `${branch}: diag1 -> diag2`);
  r = await c.save('diag2', diag2(branch)); ok(r.json?.ok, `${branch}: pivot saved`);
  for (const [i, [screen, values]] of branchScreens.entries()) {
    r = await c.save(screen, values);
    ok(r.json?.ok, `${branch}: ${screen} saved (next=${r.json?.next})`);
    if (!r.json?.ok) console.log(JSON.stringify(r.json));
    if (i < branchScreens.length - 1) ok(!r.json?.completed, `${branch}: ${screen} does not complete the form`);
  }
  ok(r.json?.ok && r.json.completed && r.json.next === 'done', `${branch}: the last screen of the branch completes the form`);
  r = await c.save('photo', {});
  ok(r.status === 422 || r.status === 409 || r.json?.fatal === 'unknown_screen', `${branch}: there is no photo screen any more`);
  const plan = await c.get('/plan');
  ok(plan.status === 200 && plan.text.includes(name), `${branch}: plan page shows name`);
  ok(plan.text.includes('Où tu en es') && plan.text.includes('À faire maintenant') && !plan.text.includes('Ta prochaine action'), `${branch}: plan says where she stands and what to do now (the roadmap's own next action is hidden)`);
  r = await c.save('profile', profile(name)); ok(r.status === 409, `${branch}: no edits after completion`);
  return c;
}

const A = await run('A', 'Aïcha Mbarga', [
  ['a1', { A1: 'Je fais du mobile', A2: ['mobile', 'web'], A3: 'Flutter, Firebase' }],
  ['a2', { A4: 'Un bug tenace sur la synchronisation hors-ligne', A5: 'Flutter', A6: 'Les tests', A7: ['demo', 'lecons'] }],
]);
await run('B', 'Brenda Ndi', [
  ['b1', { B1: 'cyber', B2: '', B3: 'debutant' }],
  ['b2', { B4: ['decouverte', 'enjeux'], B5: 'Un audit de sécurité' }],
]);
const C = await run('C', 'Carole Fotso', [
  ['c1', { C1: 'Flutter sans stress', C2: 'debutant', C3: 'les widgets', C4: 'le state', C5: 'les tests', C6: 'une checklist' }],
  ['c2', { 'C-abstract': 'Flutter sans stress\n\nCe talk s’adresse aux débutant·es. Ensemble, nous verrons les widgets, le state et les tests.' }],
]);
await run('D', 'Danielle Eto', [
  ['d1', { 'D1-a': 'Mon titre', 'D1-b': 'Ce talk s’adresse aux débutantes. Vous allez repartir avec une méthode.', 'D1-c': 'debutant', 'D1-d': 'soumise' }],
  ['d2', { chk_ideas: '1', chk_duration: '', chk_bio: '1', chk_photo: '' }],
]);

// speaker photo: added from the roadmap, once the form is sent
{
  const c = new Client();
  await c.start(profile('Eve Photo'));
  await c.save('diag1', diag1); await c.save('diag2', diag2('B'));
  await c.save('b1', { B1: 'web', B3: 'tous' });
  let r = await c.save('b2', { B4: ['retour'] });
  ok(r.json?.completed, 'photo: the form is complete without any photo');
  const up = await photo(c);
  ok(up.status === 200 && up.json.photos.length === 1 && up.json.photos[0].width === 1, 'photo: PNG accepted after the form, dims parsed');
  const bad = new FormData(); bad.append('file', new Blob(['not an image'], { type: 'image/png' }), 'x.png');
  const br = await fetch(BASE + '/api/diag/photo', { method: 'POST', body: bad, headers: { cookie: c.cookie() } });
  ok(br.status === 422, 'photo: non-image rejected');
  const img = await fetch(BASE + `/api/photos/${up.json.photos[0].id}`, { headers: { cookie: c.cookie() } });
  ok(img.status === 200 && img.headers.get('content-type') === 'image/png', 'photo: owner can read it');
  const anon = await fetch(BASE + `/api/photos/${up.json.photos[0].id}`);
  ok(anon.status === 404, 'photo: anonymous cannot read it (404, like a photo that does not exist: never « forbidden »)');
  r = await c.post('/api/diag/consent', { consent: true });
  ok(r.status === 200 && r.json?.ok, 'photo: consent is recorded from the roadmap');
  const plan = await c.get('/plan');
  ok(plan.status === 200 && plan.text.includes('Ta photo de speaker'), 'photo: the roadmap offers the photo section');
}

// the coach space is closed to visitors: a redirect and nothing from the page in the response body
// (Next renders a page next to its layout, so a check in the layout alone still lets the page's data into the body)
{
  const names = ['Aïcha Mbarga', 'Brenda Ndi', 'Carole Fotso', 'Danielle Eto'];
  for (const path of ['/admin', '/admin/candidates', '/admin/candidates/1', '/admin/events', '/admin/settings', '/admin/emails', '/admin/coaches']) {
    const r = await fetch(BASE + path, { redirect: 'manual' });
    const body = await r.text();
    ok(r.status === 307 && (r.headers.get('location') ?? '').endsWith('/admin/login'), `admin ${path}: a visitor is sent to the login`);
    ok(body.length < 30000 && !names.some((n) => body.includes(n)) && !/@example\.com/.test(body), `admin ${path}: no page data in the response body (${body.length} bytes)`);
  }
}

// a coach session, opened the way a coach does: their email on the login page, then the code. The code travels by email, so one of our
// own is planted on the row the app issued (hash of 123456, the formula of login-codes.ts). Needs SESSION_SECRET and DATABASE_URL.
const unescapeHtml = (v) => v.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const hiddenFields = (html) => [...html.matchAll(/<input[^>]*type="hidden"[^>]*>/g)].map((m) => [unescapeHtml(m[0].match(/name="([^"]*)"/)?.[1] ?? ''), unescapeHtml(m[0].match(/value="([^"]*)"/)?.[1] ?? '')]).filter(([n]) => n);
const loginPost = async (path, fields, ip) => {
  const fd = new FormData();
  for (const [n, v] of fields) fd.append(n, v);
  const r = await fetch(BASE + path, { method: 'POST', body: fd, headers: { 'x-forwarded-for': ip }, redirect: 'manual' });
  return { status: r.status, location: r.headers.get('location') ?? '', text: await r.text(), cookies: (r.headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0]).filter((c) => !c.endsWith('=')) };
};
/** Asks for a code on the login page; returns the code step's page (its hidden fields carry the verify action). */
const askCode = async (email, ip) => {
  const login = hiddenFields(await (await fetch(BASE + '/admin/login', { headers: { 'x-forwarded-for': ip } })).text());
  return { asked: await loginPost('/admin/login', [...login, ['email', email]], ip), login };
};
/** Signs a team member in through the login page (email, then a planted code); her session cookie, or '' when no session opened. */
async function signInMember(email) {
  const ip = randomIp();
  const { asked } = await askCode(email, ip);
  const step = hiddenFields(asked.text);
  const code = await plantCode(email, 'coach');
  const r = await loginPost('/admin/login', [...step.filter(([n]) => n !== 'email'), ['email', email], ['code', code]], ip);
  return r.location.endsWith('/admin') ? r.cookies.join('; ') : '';
}
let coachCookiePromise = null;
/** The first active member (the seed makes her admin and coach): every page is hers. */
function coachCookie() {
  if (!process.env.SESSION_SECRET || !process.env.DATABASE_URL) return Promise.resolve('');
  return (coachCookiePromise ??= (async () => {
    const sql = await getSql();
    const [row] = await sql`select email from coaches where active = 1 order by id limit 1`;
    return row ? signInMember(row.email) : '';
  })());
}

// the coach space with a real session: hand-typed URLs, labels, track forms, simultaneous submissions
if (!process.env.SESSION_SECRET) console.log('SKIP  coach session checks (SESSION_SECRET not set)');
else {
  const cookie = await coachCookie();
  ok(!!cookie, 'coach space: email + code open a session and the dashboard');
  const admin = async (path) => { const r = await fetch(BASE + path, { headers: { cookie }, redirect: 'manual' }); return { status: r.status, text: await r.text() }; };
  const ficheId = async (name) => Math.max(0, ...[...(await admin(`/admin/candidates?q=${encodeURIComponent(name)}`)).text.matchAll(/\/admin\/candidates\/(\d+)/g)].map((m) => Number(m[1])));

  for (const path of ['/admin/candidates/abc', '/admin/candidates/1.5', '/admin/candidates/99999999999', '/admin/candidates/0']) {
    ok((await admin(path)).status === 404, `coach space: ${path} is a 404, not a server error`);
  }
  for (const query of ['order=__proto__', 'order=constructor-asc', 'order=name-sideways', 'start=__proto__', 'start=Z', 'status=nope', 'coach=abc', 'page=-3', 'page=99999', 'page=abc', 'q=a&q=b', 'order=name-asc&order=status-desc', 'order=received-asc&status=diagnostic_recu']) {
    ok((await admin(`/admin/candidates?${query}`)).status === 200, `coach space: ?${query} is accepted`);
  }
  const listHtml = (await admin('/admin/candidates')).text.replace(/<!-- -->/g, '');
  ok(/aria-label="Filtrer par statut"/.test(listHtml) && /Toutes<span>\d+<\/span>/.test(listHtml) && /aria-sort="descending"/.test(listHtml), 'coach space: the list has status tabs with counts and a sorted column');
  const dash = await admin('/admin');
  ok(/<title>Tableau de bord · Espace coach · SheSpeaks<\/title>/.test(dash.text) && /<div class="admin-root"[^>]*lang="fr"/.test(dash.text), 'coach space: page title and French language marker');
  // the frame: a menu with the six pages, the current one marked, a skip link, a search that goes to the list
  const menu = (html) => html.slice(html.indexOf('aria-label="Navigation principale"'), html.indexOf('</nav>', html.indexOf('aria-label="Navigation principale"')));
  const current = (html) => [...menu(html).matchAll(/<a\b[^>]*aria-current="page"[^>]*>/g)].map((m) => m[0].match(/href="([^"]*)"/)?.[1]);
  ok(/<nav[^>]*aria-label="Navigation principale"/.test(dash.text) && ['/admin', '/admin/candidates', '/admin/events', '/admin/coaches', '/admin/settings', '/admin/emails'].every((h) => dash.text.includes(`href="${h}"`)), 'coach space: the menu links to the six pages');
  ok(JSON.stringify(current(dash.text)) === '["/admin"]' && JSON.stringify(current((await admin('/admin/candidates')).text)) === '["/admin/candidates"]', 'coach space: the menu marks the current page');
  ok(/href="#contenu"/.test(dash.text) && /<main[^>]*id="contenu"/.test(dash.text) && /<form[^>]*role="search"[^>]*action="\/admin\/candidates"|<form[^>]*action="\/admin\/candidates"[^>]*role="search"/.test(dash.text), 'coach space: skip link, main landmark and search form');

  // an unknown filter value is ignored (the drop-down shows « Tous »), it never empties the list
  const total = (html) => html.replace(/<!-- -->/g, '').match(/Toutes<span>(\d+)<\/span>/)?.[1];
  const all = total((await admin('/admin/candidates')).text);
  for (const query of ['start=Z', 'status=nope', 'coach=abc', 'event=zzz']) {
    ok(total((await admin(`/admin/candidates?${query}`)).text) === all, `coach space: ?${query} is ignored (same list as without)`);
  }
  // the other pages, with a marker of their own
  for (const [path, marker] of [['/admin/events', 'Ajouter un événement'], ['/admin/coaches', 'Inviter une personne'], ['/admin/settings', 'Configuration du serveur'], ['/admin/emails', 'Resend']]) {
    const r = await admin(path);
    ok(r.status === 200 && r.text.includes(marker), `coach space: ${path} renders (« ${marker} »)`);
  }

  const id = await ficheId('Aïcha Mbarga');
  for (const [tab, marker] of [['reponses', 'Faisons connaissance'], ['notes', 'Notes de suivi'], ['photos', 'Photos de speaker'], ['plan', 'tel que la candidate le voit']]) {
    const r = await admin(`/admin/candidates/${id}?tab=${tab}`);
    ok(r.status === 200 && r.text.includes(marker), `fiche: the ${tab} tab renders (« ${marker} »)`);
  }
  const fiche = await admin(`/admin/candidates/${id}`);
  ok(fiche.status === 200 && /<dt>Ancienneté<\/dt><dd>1 an à moins de 3 ans<\/dd>/.test(fiche.text), 'fiche: seniority shows its label, not the code');
  // a field named "id" hides form.id, and React then drops the clicked button's value: the buttons would silently do nothing
  const forms = fiche.text.split('<form').slice(1).map((f) => f.slice(0, f.indexOf('</form>')));
  // no track yet (nothing is generated at the end of the form): the « Générer » and « Ajouter » forms are the track forms then
  const named = forms.filter((f) => /<(button|input)[^>]*name="op"/.test(f));
  ok(named.length > 0 && named.every((f) => !/<input[^>]*name="id"/.test(f) && /<input[^>]*name="cid"/.test(f)), `fiche: the ${named.length} track forms carry the candidate as "cid", not "id"`);

  // AI title suggestions: the button when the server has a key, otherwise the note that they are off (CI has no key); never both
  const aiOn = /<button(?:(?!<\/button>)[^])*Suggérer avec l’IA/.test(fiche.text); // the help line also names the button, so look for the button itself
  const aiOff = fiche.text.includes('Suggestions de l’IA non activées');
  ok(aiOn !== aiOff, `fiche: AI suggestions show their button (key set) or the note that they are off, not both nor neither (button: ${aiOn}, note: ${aiOff})`);

  // the last screen sent twice at once: the tracks and the mails must not be doubled
  const racer = async (name) => {
    const c = new Client();
    await c.start(profile(name)); await c.save('diag1', diag1); await c.save('diag2', diag2('B')); await c.save('b1', { B1: 'web', B3: 'tous' });
    return c;
  };
  const twice = await racer('Race Double');
  const [r1, r2] = await Promise.all([twice.save('b2', { B4: ['retour'] }), twice.save('b2', { B4: ['retour'] })]);
  ok(r1.json?.ok && (r2.json?.ok || r2.json?.fatal === 'already_completed'), 'race: both simultaneous submissions are answered');
  const once = await racer('Race Single');
  await once.save('b2', { B4: ['retour'] });
  // nothing is generated at the end of the form any more (the coach generates the tracks): the coach's « new interest » email is what must not double
  // the email leaves after the response: wait until the single submission's is logged before comparing
  let emails = '';
  const count = (name) => emails.split(`Nouvel intérêt reçu : ${name}`).length - 1;
  for (let k = 0; k < 20; k++) {
    emails = (await admin('/admin/emails')).text;
    if (count('Race Single') > 0) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  await new Promise((r) => setTimeout(r, 1000)); // a doubled email of the double submission would have landed by now
  emails = (await admin('/admin/emails')).text;
  const [nTwice, nOnce] = [count('Race Double'), count('Race Single')];
  ok(nOnce > 0 && nTwice === nOnce, `race: the coach email is not doubled (${nTwice} for two simultaneous submissions, ${nOnce} for one)`);
  ok(!/class="a-track[ "]/.test((await admin(`/admin/candidates/${await ficheId('Race Single')}`)).text), 'no track is generated when she sends her form: the coach generates them');
}

// a member who is coach only: the admin pages and a candidate assigned to someone else are « not found » for her, and her lists never
// name that candidate. Her account is created here and removed at the end; the candidate stays, like the others of the run.
if (!process.env.SESSION_SECRET || !process.env.DATABASE_URL) console.log('SKIP  coach-only checks (SESSION_SECRET or DATABASE_URL not set)');
else {
  const sql = await getSql();
  const name = 'Zoé Horsperimetre';
  const theirs = new Client();
  await theirs.start(profile(name));
  const [first] = await sql`select id from coaches where active = 1 order by id limit 1`;
  const [cand] = await sql`update candidates set coach_id = ${first.id} where email = ${profile(name).P4} returning id`;
  ok(!!cand, 'coach only: a candidate assigned to the first member exists');
  const email = `coachseule${RUN}@example.com`;
  const [member] = await sql`insert into coaches (name, email) values ('Coach Seule', ${email}) returning id`;
  try {
    await sql`insert into team_roles (coach_id, role, granted_by) values (${member.id}, 'coach', ${first.id})`;
    const cookie = await signInMember(email);
    ok(!!cookie, 'coach only: email + code open her session');
    const page = async (path) => { const r = await fetch(BASE + path, { headers: { cookie }, redirect: 'manual' }); return { status: r.status, text: await r.text() }; };
    for (const path of ['/admin/emails', '/admin/settings', '/admin/coaches', `/admin/candidates/${cand?.id}`]) {
      const r = await page(path);
      ok(r.status === 404 && !r.text.includes(name), `coach only: ${path} is a 404 (${r.status}), and says nothing of the candidate`);
    }
    for (const path of ['/admin', '/admin/candidates']) {
      const r = await page(path);
      ok(r.status === 200 && !r.text.includes(name), `coach only: ${path} renders (${r.status}) without the name of a candidate who is not hers`);
    }
    // the control: the same name is on the first member's list, so its absence above means something
    const adminCookie = await coachCookie();
    const list = await (await fetch(BASE + `/admin/candidates?q=${encodeURIComponent(name)}`, { headers: { cookie: adminCookie } })).text();
    ok(list.includes(name), 'coach only: the first member (admin) does see that candidate in the list');
  } finally {
    await sql`delete from coaches where id = ${member.id}`; // her roles and sessions go with her
  }
}

// sign in with email and code; the old personal links open nothing
{
  const old = await fetch(BASE + '/reprendre/x', { redirect: 'manual' });
  ok([307, 308, 303].includes(old.status) && (old.headers.get('location') ?? '').endsWith('/acces?lien=ancien') && !(old.headers.getSetCookie?.() ?? []).length, 'resume: an old personal link goes to /acces?lien=ancien and sets no cookie');
  ok((await (await fetch(BASE + '/acces?lien=ancien')).text()).includes('role="status"'), 'resume: the sign-in page explains the old link');
  const c = new Client();
  await c.start(profile('Fanny Resume'));
  ok(hasSession(c), 'resume: the form, once its code is typed, opened a session');
  if (!process.env.SESSION_SECRET || !process.env.DATABASE_URL) console.log('SKIP  sign in with a planted code (SESSION_SECRET or DATABASE_URL not set)');
  else {
    const email = profile('Fanny Resume').P4;
    const sql = await getSql();
    const mailbox = email.toLowerCase(); // the smoke's addresses carry no +tag or dots, so the app's mailboxKey leaves them as they are
    try {
      const c2 = new Client();
      const asked = await c2.post('/api/acces', { email });
      ok(asked.status === 200 && asked.json?.ok === true, 'resume: a code is requested through the API');
      // a production build issues the code after the response (after()), and issuing voids every unused code of the mailbox: wait for the API's row before planting ours
      let issued = false;
      for (let k = 0; k < 40 && !issued; k++) {
        issued = (await sql`select 1 from login_codes where purpose = 'candidate' and mailbox = ${mailbox} and used_at is null`).length > 0;
        if (!issued) await new Promise((r) => setTimeout(r, 250));
      }
      ok(issued, 'resume: the code requested through the API reaches the database (within 10 s)');
      // the code travels by email: plant a row of our own for the same purpose and mailbox (hash of 123456, the formula of login-codes.ts)
      const hash = crypto.createHmac('sha256', process.env.SESSION_SECRET).update(`candidate:${mailbox}:123456`).digest('hex');
      await sql`insert into login_codes (purpose, mailbox, code_hash, expires_at) values ('candidate', ${mailbox}, ${hash}, (now() at time zone 'utc') + interval '10 minutes')`;
      ok((await c2.get('/plan')).location?.endsWith('/acces'), 'resume: without a session /plan goes to /acces');
      const bad = await new Client().post('/api/acces/code', { email, code: '000000' });
      ok(bad.status === 400 && bad.json?.ok === false, 'resume: a wrong code is refused');
      const unknown = await new Client().post('/api/acces/code', { email: `nobody-${RUN}@example.com`, code: '123456' });
      ok(unknown.status === 400 && JSON.stringify(unknown.json) === JSON.stringify(bad.json), 'resume: an unknown address gets the same answer as a wrong code');
      const r = await c2.post('/api/acces/code', { email, code: '123456' });
      ok(r.status === 200 && r.json?.ok && r.json.next === '/interet' && r.json.others === 0 && hasSession(c2), 'resume: the code opens her dossier on a new device');
      const d = await c2.get('/interet');
      ok(d.status === 200, 'resume: her form page renders with the session');
      ok((await new Client().post('/api/acces/code', { email, code: '123456' })).status === 400, 'resume: a code works once');
      const before = c2.cookie();
      const out = await c2.post('/api/acces/sortir', {});
      ok(out.status === 303 && !hasSession(c2), 'resume: signing out clears the session');
      ok((await c2.get('/interet')).status === 200 && !hasSession(c2), 'resume: after signing out the form no longer knows her');
      const replay = await fetch(BASE + '/plan', { headers: { cookie: before }, redirect: 'manual' });
      ok(replay.status === 307 && (replay.headers.get('location') ?? '').endsWith('/acces'), 'resume: the signed-out cookie, replayed, opens nothing (revoked on the server)');
      ok((await c.get('/interet')).status === 200 && hasSession(c), 'resume: her other device keeps its own session');
    } finally { /* the connection is shared: closed at the end of the run */ }
  }
}
// coach login: public through the footer link, so the form and the code check must really be rate limited
{
  // a random client IP per run (sent as x-forwarded-for: the proxy appends it, so it is the client address the limits see): re-running within 10 minutes must not share a counter
  const fakeIp = () => `198.51.100.${1 + Math.floor(Math.random() * 250)}`;
  const gone = await fetch(BASE + '/admin/verify?token=x', { redirect: 'manual' });
  ok(gone.status === 307 && new URL(gone.headers.get('location') ?? '', BASE).pathname === '/admin/login' && !(gone.headers.getSetCookie?.() ?? []).length,
    `coach login: an old /admin/verify link leads to the sign-in page, setting nothing (${gone.status} ${gone.headers.get('location')})`);
  const page = await (await fetch(BASE + '/admin/login')).text();
  ok(/Recevoir mon code/.test(page) && !/Code reçu par email/.test(page), 'coach login: the first step asks for the email only');

  const ip = fakeIp();
  const email = `nobody-${Date.now()}@example.com`;
  let neutral = 0;
  let step2 = null;
  for (let i = 1; i <= 5; i++) {
    const { asked } = await askCode(email, ip);
    if (/Code reçu par email/.test(asked.text) && /vient d’y être envoyé/.test(asked.text)) { neutral++; step2 = asked; }
  }
  ok(neutral === 5, 'coach login: 5 requests for an unknown address get the neutral code step');
  const sixth = (await askCode(email, ip)).asked;
  ok(/Trop de demandes de code/.test(sixth.text) && !/Code reçu par email/.test(sixth.text), 'coach login: the 6th request for the same address is refused');
  if (process.env.DATABASE_URL && process.env.SESSION_SECRET) {
    const sql = await getSql();
    ok((await sql`select 1 from login_codes where purpose = 'coach' and mailbox = ${email}`).length === 0, 'coach login: an unknown address leaves no login_codes row');
  }

  // code tries: 20 per address and window, whatever the email typed; the 21st is limited
  const ip2 = fakeIp();
  const step = hiddenFields((await askCode(`nobody2-${Date.now()}@example.com`, ip2)).asked.text).filter(([n]) => n !== 'email');
  let wrong = 0;
  // a new address every time: one mailbox takes only ten wrong codes an hour, and that ceiling is not what is checked here
  for (let i = 1; i <= 20; i++) wrong += /Ce code n’est pas valable/.test((await loginPost('/admin/login', [...step, ['email', `${i}-${email}`], ['code', '000000']], ip2)).text) ? 1 : 0;
  ok(wrong === 20, 'coach login: 20 wrong codes are answered « pas valable »');
  const limited = await loginPost('/admin/login', [...step, ['email', `21-${email}`], ['code', '000000']], ip2);
  ok(/Trop d’essais/.test(limited.text) && !limited.cookies.length, 'coach login: the 21st code try from the same IP is limited');
}
// Starting the form emails a code to the address typed, and reminders and the confirmation follow the address on the profile: at most 3
// codes per mailbox and hour (« +tag » is the same mailbox), 5 address changes per candidate and day, and 30 attempts per address.
{
  const base = `limite${RUN}`;
  const answerOf = (r) => { const { devCode, ...rest } = r.json ?? {}; return JSON.stringify([r.status, rest]); }; // devCode exists only on a dev server
  // the profile asks for a code and creates nothing; the code typed creates the dossier
  const first = await new Client().save('profile', profile('Limite Email', { P4: `${base}@example.com` }));
  ok(first.status === 202 && first.json?.fatal === 'code_needed' && first.json?.ok === false, 'start: « Ton profil » answers code_needed (202), no dossier yet');
  const wrongCode = await fetch(BASE + '/api/diag/verify', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': randomIp() }, body: JSON.stringify({ email: `${base}@example.com`, code: '000000' }) });
  ok(wrongCode.status === 400 && !(wrongCode.headers.getSetCookie?.() ?? []).length, 'start: a wrong code opens nothing (400, no cookie)');
  const owner = new Client();
  ok((await owner.save('profile', profile('Limite Email', { P4: `${base}@example.com` }))).json?.fatal === 'code_needed', 'start: asked again for the same address');
  const typed = await owner.post('/api/diag/verify', { email: `${base}@example.com`, code: (await plantCode(`${base}@example.com`)) ?? '' });
  ok(typed.status === 200 && typed.json?.ok === true && typed.json.next === 'diag1' && hasSession(owner), 'start: the code typed creates the dossier and opens the session');
  // she lost the form's tab: the same code, typed on /acces, still creates her dossier with her answers
  const tab = new Client();
  ok((await new Client().save('profile', profile('Onglet Perdu', { P4: `tab${RUN}@example.com` }))).json?.fatal === 'code_needed', 'start: a new address asks for a code');
  const viaAccess = await tab.post('/api/acces/code', { email: `tab${RUN}@example.com`, code: (await plantCode(`tab${RUN}@example.com`)) ?? '' });
  ok(viaAccess.status === 200 && viaAccess.json?.next === '/interet' && hasSession(tab), `start: the form's code typed on /acces creates the dossier and opens the session (${viaAccess.status})`);
  // the same answer whether or not the address already has a dossier (a stranger learns nothing): a known mailbox (any « +tag », any case) and an unknown one
  const known = await new Client().save('profile', profile('Limite Email', { P4: `${base}+a@example.com` }));
  const unknown = await new Client().save('profile', profile('Limite Email', { P4: `unknown${RUN}@example.com` }));
  ok(answerOf(known) === answerOf(unknown) && known.json?.fatal === 'code_needed' && !('canStartNew' in (known.json ?? {})), 'start: a known and an unknown address get the same answer');
  // 3 codes per mailbox and hour: first, owner's second, + the +a above are three; the fourth is refused
  const fourth = await new Client().save('profile', profile('Limite Email', { P4: `${base.toUpperCase()}+b@example.com` }));
  ok(fourth.status === 429 && fourth.json?.fatal === 'email_rate_limited', `creation limit: a fourth code for one mailbox in an hour is refused (${fourth.status})`);
  const other = await new Client().start(profile('Limite Autre'));
  ok(other.json?.ok === true, 'creation limit: another mailbox is not affected');

  const cookie = await coachCookie();
  if (cookie) {
    const list = await (await fetch(BASE + `/admin/candidates?q=${base}`, { headers: { cookie } })).text();
    const ids = new Set([...list.matchAll(/\/admin\/candidates\/(\d+)/g)].map((m) => m[1]));
    ok(ids.size === 1, `one journey per address: the repeated starts created no second candidate (${ids.size} for that mailbox, expected 1)`);
  } else console.log('SKIP  one journey per address: repeated starts create nothing (SESSION_SECRET not set)');

  // a typo elsewhere on the screen must not use up the mailbox allowance
  const typos = [];
  for (let i = 0; i < 4; i++) typos.push((await new Client().save('profile', profile('Limite Faute', { P4: `faute${RUN}@example.com`, P3: 'abc' }))).status);
  ok(typos.every((x) => x === 422), `creation limit: invalid screens answer 422 and are not counted (${typos.join(',')})`);
  ok((await new Client().start(profile('Limite Faute', { P4: `faute${RUN}@example.com` }))).json?.ok === true, 'creation limit: the corrected screen is then accepted');
  const yop = await new Client().save('profile', profile('Limite Jetable', { P4: `jetable${RUN}@yopmail.com` }));
  ok(yop.status === 422 && yop.json?.errors?.P4 === 'disposable_email', 'a disposable domain is refused before any code is sent');

  // changing the address of an existing candidate counts like starting with it (the reminders would go to the new address): a code to the
  // new address, at most 3 per mailbox and hour
  const changer = new Client();
  ok((await changer.start(profile('Limite Change', { P4: `decoy${RUN}@example.com` }))).json?.ok === true, 'creation limit: a candidate starts with her own address');
  const target = `chg${RUN}@example.com`;
  for (const n of [1, 2]) {
    const c = new Client();
    await c.start(profile(`Limite Change ${n}`, { P4: `decoy${n}${RUN}@example.com` }));
    const asked = await c.save('profile', profile(`Limite Change ${n}`, { P4: target }));
    ok(asked.json?.fatal === 'code_needed', `creation limit: change ${n} to that mailbox asks for a code`);
  }
  const toVictim = await changer.save('profile', profile('Limite Change', { P4: target }));
  ok(toVictim.json?.fatal === 'code_needed', 'creation limit: the third use of that mailbox still asks for a code');
  const toVictim4 = await changer.save('profile', profile('Limite Change', { P4: `CHG${RUN}+z@example.com` }));
  ok(toVictim4.status === 429 && toVictim4.json?.fatal === 'email_rate_limited', 'creation limit: changing to a mailbox already used three times is refused');
  // the change is applied only once the code is typed, and then every other device of that dossier is signed out
  const otherDevice = new Client();
  otherDevice.jar = { ...changer.jar };
  ok((await otherDevice.get('/interet')).status === 200 && hasSession(otherDevice), 'change: her other device has a session before the change');
  const fresh = `fresh${RUN}@example.com`;
  const changed = await changer.start(profile('Limite Change', { P4: fresh }));
  ok(changed.status === 200 && changed.json?.ok === true && hasSession(changer), 'change: the code sent to the new address applies it and gives this device a fresh session');
  const stale = await fetch(BASE + '/plan', { headers: { cookie: otherDevice.cookie() }, redirect: 'manual' });
  ok(stale.status === 307 && (stale.headers.get('location') ?? '').endsWith('/acces'), 'change: the other device was signed out when the address changed');
  const resaves = [];
  for (let i = 0; i < 4; i++) resaves.push((await changer.save('profile', profile('Limite Change', { P4: `Fresh${RUN}+x@example.com` }))).json?.ok === true);
  ok(resaves.every(Boolean), 'creation limit: saving the same mailbox again (Back, then Next) costs nothing and sends no code');
  // one cookie must not be able to use up the allowance of any number of mailboxes: 5 change requests per candidate and day (3 used above)
  const moves = [];
  for (let i = 1; i <= 3; i++) moves.push(await changer.save('profile', profile('Limite Change', { P4: `move${i}${RUN}@example.com` })));
  ok(moves.slice(0, 2).every((m) => m.json?.fatal === 'code_needed') && moves[2].status === 429 && moves[2].json?.fatal === 'rate_limited', `creation limit: a candidate can ask to change her address 5 times a day, the next one is refused (${moves.map((m) => m.status).join(',')})`);

  const flood = new Client();
  let refusedAt = 0;
  let last;
  for (let i = 1; i <= 31 && !refusedAt; i++) { last = await flood.save('profile', {}); if (last.status === 429) refusedAt = i; }
  ok(refusedAt === 31, `creation limit: the 31st attempt from one address in an hour is refused (refused at attempt ${refusedAt || 'never'})`);
  ok(Number(last?.retryAfter) > 0, `creation limit: the refusal says when to come back (Retry-After: ${last?.retryAfter})`);
  flood.jar[SESSION_COOKIES[0]] = 'made-up-token';
  const bogus = await flood.save('profile', {});
  ok(bogus.status === 429 && bogus.json?.fatal === 'rate_limited', 'creation limit: a made-up cookie does not skip the limit');
  const member = new Client(); // started from her own address, then comes back from the flooded one: a real cookie is never blocked
  ok((await member.start(profile('Limite Membre'))).json?.ok === true, 'creation limit: a candidate starts from her own address');
  member.ip = flood.ip;
  ok((await member.save('profile', profile('Limite Membre'))).json?.ok === true, 'creation limit: she can still save from an address that is over the limit (her cookie matches a candidate)');
}

// health: what the container healthcheck and the cutover script ask
{
  const r = await fetch(BASE + '/api/health');
  const body = await r.json().catch(() => null);
  ok(r.status === 200 && body?.ok === true && r.headers.get('cache-control')?.includes('no-store'), 'health: the database answers and the answer is not cached');
}

// lost session: /plan sends her to « Retrouver mon espace »; /api/acces answers the same for any address
{
  const r = await fetch(BASE + '/plan', { redirect: 'manual' });
  ok(r.status === 307 && (r.headers.get('location') ?? '').endsWith('/acces'), 'access: /plan without a session goes to /acces');
  const a = await fetch(BASE + '/api/acces', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': randomIp() }, body: JSON.stringify({ email: `nobody-${RUN}@example.org` }) });
  ok(a.status === 200 && (await a.json()).ok === true, 'access: an unknown address gets the same answer');
  ok((await fetch(BASE + '/acces')).status === 200, 'access: the page answers');
}

// writing to the coach needs her session
{
  const r = await fetch(BASE + '/api/espace/message', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ body: 'Bonjour' }) });
  ok(r.status === 401, 'messages: writing to the coach needs a session');
}
// the candidate's answers need her session, and refuse a proposal that is not hers
{
  const r = await fetch(BASE + '/api/espace/repondre', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ proposalId: 1, response: 'approuvee' }) });
  ok(r.status === 401, 'space: answering needs a session');
  const c = new Client();
  await c.start(profile('Espace Test'));
  const x = await fetch(BASE + '/api/espace/repondre', { method: 'POST', headers: { 'content-type': 'application/json', cookie: c.cookie() }, body: JSON.stringify({ proposalId: 999999, response: 'approuvee' }) });
  ok(x.status === 409, 'space: a proposal that is not hers is refused');
}

if (sqlPromise) await (await sqlPromise).end();
console.log(failures ? `\n${failures} FAILURE(S)` : '\nAll smoke checks passed');
process.exit(failures ? 1 : 0);
