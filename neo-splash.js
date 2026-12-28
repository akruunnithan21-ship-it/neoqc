/*
  neo-splash.js (Dec 2026): the loading screen when Neo OS starts, and while the ERP opens.
  The drawings are in neo-loading.js, the same as on the website. Which one: a super admin's one
  choice for everyone, or each person's own Home look. This PC remembers the last answer, because
  the start screen shows before anyone is signed in.
  window.NeoSplash = { save(look), erp(), done() }
*/
(function () {
  'use strict';
  var KEY = 'neo-loading', L = window.NeoLoading, over = null, wait = 0, limit = 0;
  if (!L) return;
  function look() { try { return L.pick(localStorage.getItem(KEY), 'board'); } catch (e) { return 'board'; } }
  function draw(el, name, text) { return L.mount(el, look(), { name: name, text: text, base: 'loading/', art: 'loading/' }); }
  var splash = document.getElementById('splash-screen'), line = document.getElementById('splash-status-text');
  if (splash) {
    var s = draw(splash, 'Neo OS', line ? line.textContent : 'Starting up…');
    if (line) line.remove();
    s.el.querySelector('.nl-t').id = 'splash-status-text'; // app.js writes what it is doing here
  }
  function done() { clearTimeout(wait); clearTimeout(limit); if (over) { over.close(); over = null; } }
  // Shown only when the ERP takes a moment. It never stays: opened, failed, left, or half a minute.
  function erp() { done(); wait = setTimeout(function () { over = draw(document.body, 'Neo ERP', 'Opening your modules'); }, 150); limit = setTimeout(done, 35000); }
  window.NeoSplash = {
    save: function (v) { try { if (L.pick(v, '') === v) localStorage.setItem(KEY, v); } catch (e) { /* keeps the last one */ } },
    erp: erp, done: done
  };
})();
