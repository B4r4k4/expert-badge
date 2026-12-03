/* Platform pages are for signed-in users: anyone else is sent to the login page, which brings them back here
   after signing in. Loaded synchronously in <head>, so nothing of the page is drawn first.
   Pages opened from a file or from localhost stay open (accounts need the live site). */
(function(){
  var h = location.hostname;
  if (location.protocol === 'file:' || h === 'localhost' || h === '127.0.0.1' || h === '[::1]') return;
  var ok = false;
  try {
    var a = JSON.parse(localStorage.getItem('sdaia-auth'));
    if (a && a.token && a.user) {
      var body = a.token.split('.')[0].replace(/-/g, '+').replace(/_/g, '/');
      var exp = JSON.parse(atob(body)).exp;
      ok = !exp || exp > Date.now();
      if (!ok) localStorage.removeItem('sdaia-auth');
    }
  } catch (e) {}
  if (ok) return;
  document.documentElement.style.visibility = 'hidden';
  var me = document.currentScript && document.currentScript.src;
  var root = me ? new URL('../', me).href : '/';
  var en = document.documentElement.lang === 'en';
  location.replace(root + (en ? 'en/' : '') + 'login.html?next=' + encodeURIComponent(location.pathname + location.search + location.hash));
})();
