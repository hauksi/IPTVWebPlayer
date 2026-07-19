'use strict';

/**
 * Shared client-side auth helper for every page: /, /guide, and /admin.
 * There is no server-side session here — auth is a single bearer JWT kept
 * in localStorage, set once at /login. The token payload carries isAdmin,
 * which /admin checks client-side (and the backend re-checks server-side
 * via requireAdmin — this is defense in depth, not the only check).
 *
 * Storage keys (all under one unified session):
 *   iptv_token     - the JWT
 *   iptv_username  - display name
 *   iptv_is_admin  - '1' or '0'
 */

function getAuthToken() {
  return localStorage.getItem('iptv_token') || null;
}

function getAuthUsername() {
  return localStorage.getItem('iptv_username') || null;
}

function isAuthAdmin() {
  return localStorage.getItem('iptv_is_admin') === '1';
}

function clearAuth() {
  localStorage.removeItem('iptv_token');
  localStorage.removeItem('iptv_username');
  localStorage.removeItem('iptv_is_admin');
}

/**
 * Redirect to /login if there's no token to even try, preserving the
 * current path (+ query string) as ?next= so login returns here.
 */
function requireLogin() {
  if (!getAuthToken()) {
    window.location.replace('/login?next=' + encodeURIComponent(location.pathname + location.search));
    return false;
  }
  return true;
}

/**
 * Redirect to /login if there's no token, OR to / if the signed-in account
 * isn't an admin (regular users have no business seeing the admin shell).
 * Used by /admin only.
 */
function requireAdminLogin() {
  if (!getAuthToken()) {
    window.location.replace('/login?next=' + encodeURIComponent(location.pathname + location.search));
    return false;
  }
  if (!isAuthAdmin()) {
    window.location.replace('/');
    return false;
  }
  return true;
}

/**
 * fetch() wrapper that attaches the bearer token and redirects to /login on
 * a 401 (expired/invalid token) instead of silently failing.
 */
async function authFetch(url, options = {}) {
  const token = getAuthToken();
  const headers = { ...(options.headers || {}) };
  if (token) headers['Authorization'] = `Bearer ${token}`;

  const res = await fetch(url, { ...options, headers });
  if (res.status === 401) {
    clearAuth();
    window.location.href = '/login';
    throw new Error('Session expired');
  }
  return res;
}
