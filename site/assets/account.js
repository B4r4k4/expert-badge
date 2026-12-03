/* Accounts: sign-in link in the header, the login/account page (#acct), and syncing study progress
   (units completed, reader speed, every simulator key) with the signed-in account through /api.
   Progress stays in localStorage as before; this script mirrors it to the server and back. */
(function(){
  const API = '/api';
  const AUTH = 'sdaia-auth', SYNC = 'sdaia-sync';
  const tracked = k => k === 'sdaia-done' || k === 'sdaia-speed' || /^aiexam\./.test(k);
  const EN = document.documentElement.lang === 'en';
  const me = document.currentScript && document.currentScript.src;
  const ROOT = me ? new URL('../', me).href : '';
  const LOGIN = ROOT + (EN ? 'en/' : '') + 'login.html';
  const HOME = ROOT + (EN ? 'en/' : '') + 'home.html';         // the platform
  const LANDING = ROOT + (EN ? 'en/' : '') + 'index.html';     // the front door

  const S = EN ? {
    signIn:'Sign in', account:'My account', tabIn:'Sign in', tabUp:'Create account',
    name:'Full name', email:'Email', pw:'Password', pw2:'Password (8+ characters)', submitIn:'Sign in', submitUp:'Create my account',
    hello: n => `Welcome, ${n}`, synced: t => `Your progress is saved to your account. Last sync: ${t}.`, never:'not yet',
    pending:'Changes waiting to sync…', syncNow:'Sync now', out:'Sign out', cont:'Continue studying',
    pwTitle:'Change password', pwCur:'Current password', pwNew:'New password (8+ characters)', pwSave:'Save password', pwDone:'Password changed. Other devices will need to sign in again.',
    stats: (u, q) => `Units completed: ${u} · Questions seen in the simulator: ${q}`,
    offline:'Accounts need the live site (expert-badge.netlify.app). They do not work when the page is opened from a file.',
    note:'Your progress (completed units and simulator history) is saved to your account and follows you to any device you sign in on.',
    err:{ email_taken:'This email already has an account. Sign in instead.', bad_email:'Enter a valid email address.', weak_password:'The password must be at least 8 characters.',
      name_required:'Enter your name.', bad_credentials:'Wrong email or password.', locked:'Too many failed attempts. Try again in 15 minutes.',
      too_large:'The progress data is too large to save.', network:'Could not reach the server. Check your connection and try again.', server_error:'Server error. Try again shortly.' }
  } : {
    signIn:'دخول', account:'حسابي', tabIn:'تسجيل الدخول', tabUp:'حساب جديد',
    name:'الاسم الكامل', email:'البريد الإلكتروني', pw:'كلمة المرور', pw2:'كلمة المرور (8 أحرف على الأقل)', submitIn:'دخول', submitUp:'أنشئ حسابي',
    hello: n => `مرحبًا، ${n}`, synced: t => `تقدّمك محفوظ في حسابك. آخر مزامنة: ${t}.`, never:'لم تتم بعد',
    pending:'توجد تغييرات بانتظار المزامنة…', syncNow:'زامن الآن', out:'تسجيل الخروج', cont:'تابع المذاكرة',
    pwTitle:'تغيير كلمة المرور', pwCur:'كلمة المرور الحالية', pwNew:'كلمة المرور الجديدة (8 أحرف على الأقل)', pwSave:'احفظ كلمة المرور', pwDone:'تم تغيير كلمة المرور. ستحتاج الأجهزة الأخرى إلى تسجيل الدخول من جديد.',
    stats: (u, q) => `الوحدات المكتملة: ${u} · الأسئلة التي مرّت بك في المحاكي: ${q}`,
    offline:'الحسابات تعمل على الموقع المنشور (expert-badge.netlify.app) فقط، ولا تعمل عند فتح الصفحة من ملف.',
    note:'يُحفظ تقدّمك (الوحدات المكتملة وسجلّ المحاكي) في حسابك، ويظهر لك على أي جهاز تسجّل الدخول منه.',
    err:{ email_taken:'هذا البريد مسجّل من قبل. سجّل الدخول بدلًا من ذلك.', bad_email:'أدخل بريدًا إلكترونيًا صحيحًا.', weak_password:'يجب ألا تقل كلمة المرور عن 8 أحرف.',
      name_required:'أدخل اسمك.', bad_credentials:'البريد أو كلمة المرور غير صحيحة.', locked:'محاولات خاطئة كثيرة. أعد المحاولة بعد 15 دقيقة.',
      too_large:'بيانات التقدّم أكبر من أن تُحفظ.', network:'تعذّر الاتصال بالخادم. تحقّق من الاتصال وأعد المحاولة.', server_error:'خطأ في الخادم. أعد المحاولة بعد قليل.' }
  };
  const errText = c => S.err[c] || S.err.server_error;
  const num = n => EN ? String(n) : String(n).replace(/\d/g, d => '٠١٢٣٤٥٦٧٨٩'[d]);

  /* ---------- storage, with the originals kept so our own writes do not count as user changes ---------- */
  const P = Storage.prototype, rawSet = P.setItem, rawDel = P.removeItem;
  const ls = {
    get(k){ try { return localStorage.getItem(k) } catch(e){ return null } },
    set(k, v){ try { rawSet.call(localStorage, k, v) } catch(e){} },
    del(k){ try { rawDel.call(localStorage, k) } catch(e){} },
    json(k, d){ try { return JSON.parse(localStorage.getItem(k)) || d } catch(e){ return d } },
    keys(){ try { return Object.keys(localStorage) } catch(e){ return [] } }
  };
  const auth = () => ls.json(AUTH, null);
  const sync = () => ls.json(SYNC, {});
  const setSync = s => ls.set(SYNC, JSON.stringify(s));

  const snapshot = () => { const o = {}; ls.keys().filter(tracked).sort().forEach(k => o[k] = ls.get(k)); return o };
  const apply = data => {
    ls.keys().filter(tracked).forEach(k => { if (!(k in data)) ls.del(k) });
    Object.entries(data).forEach(([k, v]) => { if (tracked(k)) ls.set(k, v) });
  };
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  // combine two progress sets: arrays are unioned, objects merged, otherwise `win` takes precedence
  function merge(win, lose){
    const out = {...lose, ...win};
    for (const k of Object.keys(win)) if (k in lose) {
      let a, b; try { a = JSON.parse(win[k]); b = JSON.parse(lose[k]) } catch(e){ continue }
      if (Array.isArray(a) && Array.isArray(b)) {
        const seen = new Set(a.map(x => JSON.stringify(x)));
        out[k] = JSON.stringify([...a, ...b.filter(x => !seen.has(JSON.stringify(x)))]);
      } else if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) {
        out[k] = JSON.stringify({...b, ...a});
      }
    }
    return out;
  }

  /* ---------- api ---------- */
  async function api(path, {method = 'GET', body, keepalive = false} = {}){
    const a = auth(), headers = {'content-type':'application/json'};
    if (a && a.token) headers.authorization = 'Bearer ' + a.token;
    let r;
    try { r = await fetch(API + path, {method, headers, body: body ? JSON.stringify(body) : undefined, keepalive}) }
    catch(e){ throw {code:'network'} }
    let j = {}; try { j = await r.json() } catch(e){ if (!r.ok) throw {code: r.status === 404 ? 'network' : 'server_error'} }
    if (r.status === 401 && path !== '/login' && path !== '/password') { ls.del(AUTH); throw {code:'unauthorized'} }
    if (!r.ok) throw {code: j.error || 'server_error'};
    return j;
  }

  let timer = null, pushing = null;
  async function push(keepalive = false){
    if (!auth()) return;
    clearTimeout(timer); timer = null;
    const data = snapshot();
    const big = JSON.stringify(data).length > 60000;      // keepalive bodies are capped at 64 KB
    const run = api('/progress', {method:'PUT', body:{data}, keepalive: keepalive && !big})
      .then(r => { const s = sync(); if (same(snapshot(), data)) setSync({updated:r.updated, dirty:false}); else setSync({...s, updated:r.updated}); paintStatus() })
      .catch(() => {});
    pushing = run; await run; pushing = null;
  }
  const schedule = () => { clearTimeout(timer); timer = setTimeout(push, 1500) };

  // any write to a progress key (from site.js, player.js or the simulator) marks it for upload
  const changed = k => { if (auth() && tracked(String(k))) { setSync({...sync(), dirty:true}); schedule() } };
  P.setItem = function(k, v){ rawSet.call(this, k, v); if (this === window.localStorage) changed(k) };
  P.removeItem = function(k){ rawDel.call(this, k); if (this === window.localStorage) changed(k) };
  const flush = () => { if (auth() && sync().dirty) push(true) };
  addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush() });

  // pull on page load: bring in changes made on other devices (reload once if the page's data changed)
  async function pull({preferServer}){
    const remote = await api('/progress');
    const s = sync(), local = snapshot();
    if (remote.updated && remote.updated === s.updated && !s.dirty) return;
    let next;
    if (!remote.updated) next = local;                                   // empty account: take this device's progress
    else if (s.dirty || preferServer) next = preferServer ? merge(remote.data, local) : merge(local, remote.data);
    else next = remote.data;
    apply(next);
    setSync({updated: remote.updated || 0, dirty: false});
    if (!same(next, remote.data || {})) await push();
    return !same(next, local);
  }

  /* ---------- header link ---------- */
  function paintNav(){
    const a = auth(), label = a ? (a.user.name.split(/\s+/)[0] || S.account) : S.signIn;
    // landing-style header: its own sign-in pills, and "enter" buttons that skip the login page once signed in
    const pills = document.querySelectorAll('[data-acct-pill]');
    if (pills.length) {
      pills.forEach(p => { p.textContent = label; p.href = LOGIN; if (a) p.title = S.account; else p.removeAttribute('title') });
      document.querySelectorAll('[data-enter]').forEach(e => {
        e.href = a ? HOME : LOGIN;
        const sp = e.querySelector('span'); if (sp && a) sp.textContent = S.cont;
      });
      document.querySelectorAll('[data-signup]').forEach(e => e.hidden = !!a);
      return;
    }
    const nav = document.getElementById('nav');
    let link = document.getElementById('acctLink');
    if (nav) {
      if (!link) {
        link = document.createElement('a'); link.id = 'acctLink'; link.className = 'acct-link';
        nav.insertBefore(link, nav.querySelector('.lang-switch'));
      }
    } else if (!document.getElementById('acct')) {
      // pages without the site header (the simulator): a small fixed chip
      if (!link) {
        link = document.createElement('a'); link.id = 'acctLink';
        link.style.cssText = 'position:fixed;bottom:14px;inset-inline-start:14px;z-index:60;padding:7px 14px;border-radius:999px;background:#1E2A44;color:#F7F5F0;font:600 13px/1.2 system-ui,sans-serif;text-decoration:none;box-shadow:0 4px 14px rgba(30,42,68,.25);opacity:.92';
        document.body.appendChild(link);
      }
    }
    if (!link) return;
    link.href = LOGIN + (a ? '' : '?next=' + encodeURIComponent(location.pathname + location.search));
    link.textContent = label;
    if (a) link.title = S.account; else link.removeAttribute('title');
    if (location.pathname.endsWith('/login.html')) link.setAttribute('aria-current', 'page');
  }

  /* ---------- login / account page ---------- */
  const box = document.getElementById('acct');
  const esc = s => String(s).replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
  const field = (id, label, type, ac, extra = '') => `<label class="acct-f" for="${id}"><span>${label}</span><input id="${id}" name="${id}" type="${type}" autocomplete="${ac}" required ${extra}></label>`;
  const nextUrl = () => { const n = new URLSearchParams(location.search).get('next'); return n && n.startsWith('/') && !n.startsWith('//') ? n : HOME };
  const fmtTime = t => t ? new Date(t).toLocaleString(EN ? 'en-GB' : 'ar-SA-u-nu-arab', {dateStyle:'medium', timeStyle:'short'}) : S.never;

  function paintStatus(){
    const el = document.getElementById('acctSync'); if (!el) return;
    const s = sync(); el.textContent = s.dirty ? S.pending : S.synced(fmtTime(s.updated));
  }

  function renderOut(tab = 'in'){
    const offline = location.protocol === 'file:';
    box.innerHTML = `
      <div class="acct-card">
        <div class="acct-tabs" role="tablist">
          <button type="button" role="tab" data-tab="in" aria-selected="${tab === 'in'}">${S.tabIn}</button>
          <button type="button" role="tab" data-tab="up" aria-selected="${tab === 'up'}">${S.tabUp}</button>
        </div>
        <form class="acct-form" id="acctForm" novalidate>
          ${tab === 'up' ? field('name', S.name, 'text', 'name', 'maxlength="80"') : ''}
          ${field('email', S.email, 'email', 'email', 'dir="ltr" inputmode="email"')}
          ${field('password', tab === 'up' ? S.pw2 : S.pw, 'password', tab === 'up' ? 'new-password' : 'current-password', 'dir="ltr" minlength="' + (tab === 'up' ? 8 : 1) + '"')}
          <p class="acct-err" id="acctErr" role="alert" ${offline ? '' : 'hidden'}>${offline ? S.offline : ''}</p>
          <button class="cta acct-submit" type="submit"><span>${tab === 'up' ? S.submitUp : S.submitIn}</span><i aria-hidden="true">${EN ? '→' : '←'}</i></button>
        </form>
        <p class="acct-note">${S.note}</p>
      </div>`;
    box.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => renderOut(b.dataset.tab));
    const form = document.getElementById('acctForm'), err = document.getElementById('acctErr');
    form.onsubmit = async e => {
      e.preventDefault();
      const btn = form.querySelector('button[type=submit]'); btn.disabled = true; err.hidden = true;
      const body = {email: form.email.value, password: form.password.value};
      if (tab === 'up') body.name = form.name.value;
      try {
        const r = await api(tab === 'up' ? '/register' : '/login', {method:'POST', body});
        ls.set(AUTH, JSON.stringify({token:r.token, user:r.user}));
        ls.del(SYNC);
        await pull({preferServer:true}).catch(() => {});
        location.href = nextUrl();
      } catch(x){ err.textContent = errText(x.code); err.hidden = false; btn.disabled = false }
    };
  }

  function renderIn(){
    const a = auth(), done = ls.json('sdaia-done', []), seen = ls.json('aiexam.v1.seen', {});
    const seenN = Array.isArray(seen) ? seen.length : Object.keys(seen || {}).length;
    box.innerHTML = `
      <div class="acct-card">
        <h2 class="acct-hello">${esc(S.hello(a.user.name))}</h2>
        <p class="acct-mail" dir="ltr">${esc(a.user.email)}</p>
        <p class="acct-stats">${S.stats(num(done.length), num(seenN))}</p>
        <p class="acct-sync" id="acctSync" aria-live="polite"></p>
        <div class="acct-actions">
          <a class="cta" href="${HOME}"><span>${S.cont}</span><i aria-hidden="true">${EN ? '→' : '←'}</i></a>
          <button type="button" class="pill-outline" id="acctSyncBtn">${S.syncNow}</button>
          <button type="button" class="pill-outline" id="acctOut">${S.out}</button>
        </div>
        <details class="acct-pw">
          <summary>${S.pwTitle}</summary>
          <form id="pwForm" class="acct-form" novalidate>
            <input type="email" autocomplete="username" value="${esc(a.user.email)}" hidden>
            ${field('cur', S.pwCur, 'password', 'current-password', 'dir="ltr"')}
            ${field('npw', S.pwNew, 'password', 'new-password', 'dir="ltr" minlength="8"')}
            <p class="acct-err" id="pwMsg" role="status" hidden></p>
            <button class="pill-outline" type="submit">${S.pwSave}</button>
          </form>
        </details>
      </div>`;
    paintStatus();
    document.getElementById('acctSyncBtn').onclick = async e => {
      e.target.disabled = true;
      try { if (await pull({preferServer:false})) return location.reload(); await push() } catch(x){}
      e.target.disabled = false; paintStatus();
    };
    document.getElementById('acctOut').onclick = async () => {
      if (sync().dirty) await push();
      ls.del(AUTH); ls.del(SYNC);
      ls.keys().filter(tracked).forEach(k => ls.del(k));       // leave nothing for the next person on a shared device
      location.href = LANDING;
    };
    const pf = document.getElementById('pwForm'), msg = document.getElementById('pwMsg');
    pf.onsubmit = async e => {
      e.preventDefault(); msg.hidden = true;
      try {
        const r = await api('/password', {method:'POST', body:{current:pf.cur.value, password:pf.npw.value}});
        ls.set(AUTH, JSON.stringify({...auth(), token:r.token}));
        pf.reset(); msg.textContent = S.pwDone; msg.className = 'acct-ok';
      } catch(x){ msg.textContent = errText(x.code); msg.className = 'acct-err' }
      msg.hidden = false;
    };
  }

  const render = () => { if (box) (auth() ? renderIn() : renderOut(new URLSearchParams(location.search).get('tab') === 'up' ? 'up' : 'in')) };

  /* ---------- start ---------- */
  paintNav(); render();
  if (auth() && location.protocol !== 'file:') {
    pull({preferServer:false}).then(diff => {
      if (diff && !sessionStorage.getItem('sdaia-sync-reload')) { sessionStorage.setItem('sdaia-sync-reload', '1'); location.reload() }
      else { sessionStorage.removeItem('sdaia-sync-reload'); paintStatus() }
    }).catch(x => {
      if (!x || x.code !== 'unauthorized') return;
      // the session is no longer valid (expired, or the password changed elsewhere): a locked page goes back to login
      if (document.querySelector('script[src$="assets/gate.js"]')) return location.replace(LOGIN + '?next=' + encodeURIComponent(location.pathname + location.search + location.hash));
      paintNav(); render();
    });
  }
})();
