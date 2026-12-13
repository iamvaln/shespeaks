// mail.ts imports `after` from next/server (and auth.ts next/headers, next/navigation), which Node cannot resolve outside Next: give them minimal stand-ins (`after` runs the job at once).
// Import this file first in a database test that loads code reaching mail.ts.
import { register } from 'node:module';

register('data:text/javascript,' + encodeURIComponent(`
  export async function resolve(specifier, context, next) {
    if (specifier === 'next/server') return { url: 'data:text/javascript,export const after = (job) => { void Promise.resolve().then(job); };', shortCircuit: true };
    if (specifier === 'next/headers') return { url: 'data:text/javascript,export const cookies = async () => ({ get: () => undefined, set: () => {} }); export const headers = async () => new Headers();', shortCircuit: true };
    if (specifier === 'next/navigation') return { url: 'data:text/javascript,export const redirect = (to) => { throw new Error("redirect " + to); };', shortCircuit: true };
    return next(specifier, context);
  }
`));
