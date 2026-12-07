/* Runs before the page paints (no flash). Tiny on purpose:
   - the theme and "Reduce motion" the customer chose in the menu;
   - which view a /track/… or /t/… link opens, so the landing page doesn't show first;
   - whether this is a phone (a touch screen with no mouse), because "Remember on
     this phone" is only offered there: never on a computer, which may be shared. */
(function () {
  var root = document.documentElement;
  try {
    if (matchMedia('(hover: none) and (pointer: coarse)').matches) root.setAttribute('data-device', 'phone');
  } catch (e) { /* very old browser: treat it as a computer */ }
  try {
    var t = localStorage.getItem('neo-tracker:theme');
    if (t === 'light' || t === 'dark') root.setAttribute('data-theme', t);
    if (localStorage.getItem('neo-tracker:motion') === 'reduce') root.setAttribute('data-motion', 'reduce');
  } catch (e) { /* storage blocked: follow the device */ }
  var p = location.pathname;
  if (/^\/track\/(repair|build)\/?$/.test(p)) root.setAttribute('data-boot', 'track');
  else if (/^\/t\/[^/]+\/?$/.test(p)) root.setAttribute('data-boot', 'ticket');
  // If the page script never runs, show the landing page anyway.
  setTimeout(function () { root.removeAttribute('data-boot'); }, 4000);
})();
