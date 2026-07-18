'use strict';

/**
 * Shared client-side auth gate for the player (/) and guide (/guide) pages.
 * There is no server-side session here — auth is a bearer JWT kept in
 * localStorage (same pattern the admin panel already uses), so the browser
 * pages themselves are always served, and enforcement happens in JS:
 *   1) redirect to /user-login immediately if no token is present, and
 *   2) every gated API call carries the Authorization header and is
 *      treated as a hard logout+redirect on 401 (expired/invalid token).
 * The actual API endpoints are independently gated server-side
 * (requireViewerAuth) so this is defense in depth, not the only check.
 *
 * Either an admin token (from the /admin panel) or a regular user token
 * (from /user-login) satisfies the gate — the backend's requireViewerAuth
 * middleware accepts both roles.
 */

function getViewerToken() {
  return localStorage.getItem('userToken') || localStorage.getItem('iptv_admin_token') || null;
}

function getViewerUsername() {
  return localStorage.getItem('currentUser') || (localStorage.getItem('iptv_admin_token') ? 'admin' : null);
}

function clearViewerToken() {
  localStorage.removeItem('userToken');
  localStorage.removeItem('currentUser');
  // Deliberately do NOT clear iptv_admin_token here — an expired/invalid
  // *user* token shouldn't log an admin out of the admin panel too. If the
  // admin token itself is what's invalid, the 401 handler redirects anyway
  // and the admin panel's own login check will catch it independently.
}

/** Redirect to the login page if there's no token to even try. */
function requireViewerLogin() {
  if (!getViewerToken()) {
    window.location.href = '/user-login';
    return false;
  }
  return true;
}

/**
 * fetch() wrapper that attaches the viewer's bearer token and redirects to
 * /user-login on a 401 (expired/invalid token) instead of silently failing.
 */
async function viewerFetch(url, options = {}) {
  const token = getViewerToken();
  const headers = { ...(options.headers || {}) };
  if (token) headers['Authorization'] = `Bearer ${token}`;

  const res = await fetch(url, { ...options, headers });
  if (res.status === 401) {
    clearViewerToken();
    window.location.href = '/user-login';
    // Return a never-resolving promise-like stand-in so callers awaiting
    // this don't also try to handle the response after the redirect fires.
    throw new Error('Session expired');
  }
  return res;
}
