/**
 * Where somebody was going when sign-in got in the way.
 *
 * In the address of the login page rather than in router state, because the
 * phone sign-in leaves for Google and comes back: Firebase returns to the same
 * address, and nothing else about the page survives the trip.
 */
const NEXT_PARAM = 'next';

/** The login page's address, remembering the page asked for. */
export function loginPathFor(asked: { pathname: string; search: string }): string {
  const path = `${asked.pathname}${asked.search}`;
  return path === '/' ? '/login' : `/login?${NEXT_PARAM}=${encodeURIComponent(path)}`;
}

/**
 * The page to open once signed in.
 *
 * The value is in a link anybody can write, so only a path inside this app is
 * taken: `//host` and `/\host` are other sites to a browser. The login page
 * itself is refused too, since that would be a loop.
 */
export function pathAfterLogin(search: URLSearchParams): string {
  const next = search.get(NEXT_PARAM);
  if (!next || !/^\/(?![/\\])/.test(next) || /^\/login(?:[/?#]|$)/.test(next)) return '/';
  return next;
}
