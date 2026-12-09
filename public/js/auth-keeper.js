/* Keeps the login token fresh so users never get stuck on "Invalid token".
 * - Always sends the newest saved token (pages cache it in variables at load time).
 * - Saves refreshed tokens the server sends back (X-Refresh-Token).
 * - If the session really ended, clears it and sends the user to log in once. */
(function () {
  if (window.__authKeeper) return; window.__authKeeper = true;
  var KEY = 'ksl_token', origFetch = window.fetch.bind(window), redirecting = false;
  function current() { try { return localStorage.getItem(KEY); } catch (e) { return null; } }
  // Login saves the session under several names (ksl_token, token, mys_token). Removing the main
  // one must remove them all, otherwise other pages still find a leftover token and keep the
  // user signed in after logout.
  var EXTRA = ['token', 'mys_token', 'mys_user'];
  try {
    var _rm = Storage.prototype.removeItem;
    Storage.prototype.removeItem = function (k) {
      _rm.call(this, k);
      if (this === window.localStorage && (k === KEY || k === 'ksl_user')) {
        for (var i = 0; i < EXTRA.length; i++) { if (k === KEY || EXTRA[i] === 'mys_user') _rm.call(this, EXTRA[i]); }
      }
    };
    // Leftovers from an earlier logout: no main token means nobody is signed in.
    if (!current()) { for (var j = 0; j < EXTRA.length; j++) _rm.call(localStorage, EXTRA[j]); }
  } catch (e) {}
  window.fetch = function (input, init) {
    init = init || {};
    var url = typeof input === 'string' ? input : (input && input.url) || '';
    var sameOrigin = url.indexOf('http') !== 0 || url.indexOf(location.origin) === 0;
    var isAdmin = /\/api\/(admin|subadmin)/.test(url);
    if (sameOrigin && !isAdmin && init.headers) {
      var tok = current();
      try {
        if (init.headers instanceof Headers) {
          if (/^Bearer /.test(init.headers.get('Authorization') || '') && tok) init.headers.set('Authorization', 'Bearer ' + tok);
        } else if (init.headers.Authorization && /^Bearer /.test(init.headers.Authorization) && tok) {
          init.headers = Object.assign({}, init.headers, { Authorization: 'Bearer ' + tok });
        }
      } catch (e) {}
    }
    return origFetch(input, init).then(function (res) {
      if (!sameOrigin || isAdmin) return res;
      var fresh = res.headers.get('X-Refresh-Token');
      // Only refresh a session that still exists — a late response must never log a signed-out user back in.
      if (fresh && current()) { try { localStorage.setItem(KEY, fresh); } catch (e) {} }
      if (res.status === 401 && current()) {
        res.clone().json().then(function (d) {
          if (d && d.sessionEnded && !redirecting && !/\/login/.test(location.pathname)) {
            redirecting = true;
            try { localStorage.removeItem(KEY); localStorage.removeItem('ksl_user'); } catch (e) {}
            alert('Your session ended — please log in again.');
            location.href = '/login';
          }
        }).catch(function () {});
      }
      return res;
    });
  };
})();
