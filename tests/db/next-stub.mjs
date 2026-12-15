// Stand-ins for the Next modules that Node cannot resolve outside Next, so database tests can call library code, server actions and
// route handlers. Import this file first in a database test that loads code reaching Next modules or mail.ts.
//  - next/headers: cookies().get(name) reads globalThis.__ssCookies?.[name] (a test signs a member in by putting a session key there);
//    set() does nothing.
//  - next/navigation: redirect(to) throws Error('redirect ' + to); notFound() throws Error('NEXT_NOT_FOUND').
//  - next/cache: revalidatePath and revalidateTag do nothing.
//  - next/server: after(job) runs the job at once; NextResponse is a Response with json() and redirect().
//  - '@/x' resolves to src/x.ts, or src/x.tsx when that file exists.
//  - VIGIE_URL and VIGIE_API_KEY are removed from the environment (below).
import { register } from 'node:module';

// No database test may reach a real Vigie: whatever .env.local or the shell holds, the integration starts off. The tests about Vigie
// set their own values in beforeEach and answer through setVigieFetch. (`npm run test:db` also blanks them for every file.)
delete process.env.VIGIE_URL;
delete process.env.VIGIE_API_KEY;

const modules = {
  'next/server': `
    export const after = (job) => { void Promise.resolve().then(job); };
    export class NextResponse extends Response {
      static json(body, init) {
        const headers = new Headers(init?.headers);
        if (!headers.has('content-type')) headers.set('content-type', 'application/json');
        return new NextResponse(JSON.stringify(body), { ...init, headers });
      }
      static redirect(url, init) {
        const opts = typeof init === 'number' ? { status: init } : (init ?? {});
        const headers = new Headers(opts.headers);
        headers.set('location', String(url));
        return new NextResponse(null, { ...opts, status: opts.status ?? 307, headers });
      }
    }`,
  'next/headers': `
    export const cookies = async () => ({
      get: (name) => { const value = globalThis.__ssCookies?.[name]; return value === undefined ? undefined : { name, value }; },
      set: () => {},
    });
    export const headers = async () => new Headers();`,
  'next/navigation': `
    export const redirect = (to) => { throw new Error("redirect " + to); };
    export const notFound = () => { throw new Error("NEXT_NOT_FOUND"); };`,
  'next/cache': `
    export const revalidatePath = () => {};
    export const revalidateTag = () => {};`,
};
const urls = Object.fromEntries(Object.entries(modules).map(([k, src]) => [k, 'data:text/javascript,' + encodeURIComponent(src)]));
const srcDir = new URL('../../src/', import.meta.url).href;

register('data:text/javascript,' + encodeURIComponent(`
  import { existsSync } from 'node:fs';
  const urls = ${JSON.stringify(urls)};
  const srcDir = ${JSON.stringify(srcDir)};
  export async function resolve(specifier, context, next) {
    if (Object.hasOwn(urls, specifier)) return { url: urls[specifier], shortCircuit: true };
    if (specifier.startsWith('@/')) {
      const base = new URL(specifier.slice(2), srcDir);
      if (/\\.tsx?$/.test(base.pathname)) return next(base.href, context);
      const tsx = new URL(base.href + '.tsx');
      return next(existsSync(tsx) ? tsx.href : base.href + '.ts', context);
    }
    return next(specifier, context);
  }
`));
