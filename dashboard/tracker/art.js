/*
  The drawings on the site: a PC, a laptop, a monitor, and "something else".
  Each part is a <g data-part="…"> so a page can light the part that matches
  what the customer picked (NeoArt.light). No pictures to download.
*/
(function (global) {
  'use strict';
  var n = 0;
  function blade(cx, cy, r) {
    var out = '';
    for (var i = 0; i < 7; i++) out += '<path transform="rotate(' + (i * 360 / 7).toFixed(1) + ' ' + cx + ' ' + cy + ')" d="M' + cx + ' ' + (cy - r * 0.2) + 'c' + (r * 0.1) + ' ' + (-r * 0.34) + ' ' + (r * 0.36) + ' ' + (-r * 0.5) + ' ' + (r * 0.52) + ' ' + (-r * 0.46) + 'c' + (-r * 0.02) + ' ' + (r * 0.3) + ' ' + (-r * 0.2) + ' ' + (r * 0.52) + ' ' + (-r * 0.4) + ' ' + (r * 0.56) + 'z"/>';
    return out;
  }
  function fan(id, cx, cy, r, slow) {
    return '<g class="a-fan"><circle cx="' + cx + '" cy="' + cy + '" r="' + r + '" fill="#0B0B11" stroke="#33333F" stroke-width="1.5"/>' +
      '<circle class="a-ring" cx="' + cx + '" cy="' + cy + '" r="' + (r - 4) + '" fill="none" stroke="url(#' + id + 'ring)" stroke-width="3"/>' +
      '<g class="a-spin' + (slow ? ' slow' : '') + '" fill="#2C2C38" stroke="#4A4A5A" stroke-width=".6"><circle cx="' + cx + '" cy="' + cy + '" r="' + (r * 0.86) + '" fill="transparent" stroke="none"/>' + blade(cx, cy, r) + '</g>' +
      '<circle cx="' + cx + '" cy="' + cy + '" r="' + (r * 0.22) + '" fill="#17171F" stroke="#4A4A5A"/></g>';
  }
  function defs(id) {
    return '<defs>' +
      '<linearGradient id="' + id + 'case" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#3A3A46"/><stop offset=".35" stop-color="#1C1C24"/><stop offset="1" stop-color="#101016"/></linearGradient>' +
      '<linearGradient id="' + id + 'glass" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#1D1626"/><stop offset=".6" stop-color="#0E0D15"/><stop offset="1" stop-color="#160B14"/></linearGradient>' +
      '<linearGradient id="' + id + 'metal" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#3B3B47"/><stop offset="1" stop-color="#1E1E27"/></linearGradient>' +
      '<linearGradient id="' + id + 'ring" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#FF6FA5"/><stop offset=".5" stop-color="#DA1A5D"/><stop offset="1" stop-color="#8B5CF6"/></linearGradient>' +
      '<linearGradient id="' + id + 'bar" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#FF7DAE"/><stop offset="1" stop-color="#8B5CF6"/></linearGradient>' +
      '<linearGradient id="' + id + 'screen" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#3B1230"/><stop offset=".45" stop-color="#1B1230"/><stop offset="1" stop-color="#0C2233"/></linearGradient>' +
      '<radialGradient id="' + id + 'glow"><stop stop-color="#DA1A5D" stop-opacity=".55"/><stop offset="1" stop-color="#DA1A5D" stop-opacity="0"/></radialGradient>' +
      '</defs>';
  }
  function svg(cls, w, h, body) { return '<svg class="art ' + cls + '" viewBox="0 0 ' + w + ' ' + h + '" aria-hidden="true" focusable="false">' + body + '</svg>'; }
  function lines(x, y, w, h, step, col) { var s = ''; for (var i = x; i <= x + w; i += step) s += 'M' + i + ' ' + y + 'v' + h; return '<path d="' + s + '" stroke="' + col + '" stroke-width="1" fill="none"/>'; }

  function pc() {
    var d = 'pc' + (++n) + '-', i, ram = '', cable = '';
    for (i = 0; i < 4; i++) ram += '<rect x="' + (284 + i * 15) + '" y="136" width="10" height="112" rx="2.5" fill="#23232D" stroke="#454553" stroke-width=".8"/><rect class="a-light" x="' + (284 + i * 15) + '" y="136" width="10" height="' + 34 + '" rx="2.5" fill="url(#' + d + 'bar)"/>';
    for (i = 0; i < 5; i++) cable += '<path d="M' + (352 + i * 5) + ' 434V214q0-12-12-12h-6" fill="none" stroke="' + (i % 2 ? '#DA1A5D' : '#5A5A68') + '" stroke-width="3" transform="translate(0 ' + (i * 5) + ')"/>';
    return svg('art-pc', 560, 640, defs(d) +
      '<ellipse class="a-under" cx="280" cy="606" rx="250" ry="26" fill="url(#' + d + 'glow)"/>' +
      '<rect x="92" y="594" width="70" height="14" rx="5" fill="#0C0C11"/><rect x="398" y="594" width="70" height="14" rx="5" fill="#0C0C11"/>' +
      '<g data-part="case"><rect x="40" y="24" width="480" height="574" rx="28" fill="url(#' + d + 'case)" stroke="#4A4A58" stroke-width="1.2"/>' +
      '<rect x="58" y="42" width="444" height="538" rx="16" fill="url(#' + d + 'glass)" stroke="#34343F"/>' +
      '<ellipse class="a-amb" cx="250" cy="300" rx="230" ry="200" fill="url(#' + d + 'glow)" opacity=".5"/></g>' +
      '<g data-part="board"><rect x="84" y="116" width="276" height="252" rx="8" fill="#15151C" stroke="#33333F"/>' +
        '<path d="M150 262h36v28M140 240v60M262 262v24h60M250 120v22M170 120v16h22M330 262v80M110 262v90h40M200 318h70" stroke="#3A2A3C" stroke-width="1.4" fill="none"/>' +
        '<g fill="#2B2B36"><rect x="140" y="126" width="62" height="12" rx="3"/><rect x="138" y="142" width="12" height="70" rx="3"/><rect x="292" y="286" width="46" height="40" rx="5"/></g></g>' +
      '<g data-part="net"><rect x="76" y="108" width="50" height="138" rx="9" fill="url(#' + d + 'metal)" stroke="#50505E"/>' +
        '<path d="M88 124h26M88 132h26M88 140h26" stroke="#5E5E6E" stroke-width="2"/><rect x="88" y="196" width="26" height="22" rx="3" fill="#0C0C11" stroke="#6A6A7A"/><path d="M94 218v-8h14v8" fill="none" stroke="#6A6A7A"/><circle class="a-light" cx="101" cy="232" r="3" fill="#34D399"/></g>' +
      '<g data-part="fans"><rect x="378" y="58" width="108" height="336" rx="14" fill="#121219" stroke="#33333F"/>' + fan(d, 432, 112, 47, 1) + fan(d, 432, 218, 47, 1) + fan(d, 432, 324, 47, 1) + '</g>' +
      '<g data-part="cable">' + cable + '</g>' +
      '<g data-part="cooler"><rect x="80" y="58" width="284" height="24" rx="6" fill="#1B1B23" stroke="#3E3E4B"/>' + lines(88, 62, 268, 16, 5, '#2E2E39') +
        '<g fill="#23232D" stroke="#3E3E4B" stroke-width=".8"><rect x="84" y="84" width="88" height="14" rx="4"/><rect x="178" y="84" width="88" height="14" rx="4"/><rect x="272" y="84" width="88" height="14" rx="4"/></g>' +
        '<path d="M246 170c34-14 24-56 40-74M250 194c52-8 40-70 54-98" fill="none" stroke="#08080C" stroke-width="12" stroke-linecap="round"/><path d="M246 168c34-14 24-56 40-74M250 192c52-8 40-70 54-98" fill="none" stroke="#3A3A47" stroke-width="2" stroke-linecap="round"/>' +
        '<circle cx="212" cy="188" r="46" fill="#1A1A22" stroke="#4A4A58" stroke-width="1.5"/><circle class="a-ring" cx="212" cy="188" r="39" fill="none" stroke="url(#' + d + 'ring)" stroke-width="4"/><circle cx="212" cy="188" r="32" fill="#0D0D13"/>' +
        '<image href="/brand/mark.svg" x="194" y="170" width="36" height="36"/></g>' +
      '<g data-part="ram">' + ram + '</g>' +
      '<g data-part="ssd"><rect x="150" y="252" width="118" height="26" rx="5" fill="#262631" stroke="#50505E"/><rect x="158" y="259" width="26" height="12" rx="2" fill="#0F0F15"/><rect x="190" y="259" width="26" height="12" rx="2" fill="#0F0F15"/><path d="M224 262h28M224 268h18" stroke="#6E6E80" stroke-width="2"/><circle class="a-light a-blink" cx="260" cy="265" r="2.6" fill="#FF7DAE"/></g>' +
      '<g data-part="gpu"><rect x="70" y="300" width="330" height="106" rx="14" fill="url(#' + d + 'metal)" stroke="#5A5A6A" stroke-width="1.2"/><path d="M70 330l20-30h60l-18 26v54l18 26H90l-20-30z" fill="#15151C" opacity=".5"/>' +
        fan(d, 128, 353, 43) + fan(d, 235, 353, 43) + fan(d, 342, 353, 43) +
        '<rect class="a-light" x="86" y="301" width="298" height="4" rx="2" fill="url(#' + d + 'ring)"/><rect x="62" y="296" width="8" height="114" rx="2" fill="#6A6A7A"/></g>' +
      '<g data-part="psu"><path d="M58 434h444v130a16 16 0 0 1-16 16H74a16 16 0 0 1-16-16z" fill="url(#' + d + 'metal)" stroke="#45454F"/>' +
        '<rect x="82" y="458" width="186" height="98" rx="10" fill="#0E0E14" stroke="#4A4A58"/><rect x="96" y="472" width="92" height="70" rx="6" fill="#1D1D26"/><path d="M104 484h54M104 494h40M104 504h48" stroke="#6E6E80" stroke-width="2.4"/><rect x="104" y="516" width="34" height="14" rx="3" fill="#DA1A5D"/>' +
        lines(200, 474, 56, 66, 7, '#3A3A47') + '<circle class="a-light" cx="254" cy="548" r="3" fill="#34D399"/>' +
        '<image href="/brand/logo-white.svg" x="312" y="494" width="158" height="26" opacity=".9"/></g>' +
      '<g class="a-shine"><path d="M58 210L226 42h64L58 274z" fill="#fff" opacity=".035"/><path d="M58 330L346 42h22L58 352z" fill="#fff" opacity=".03"/></g>' +
      '<rect class="a-light" x="452" y="30" width="36" height="5" rx="2.5" fill="url(#' + d + 'ring)"/>');
  }

  function screenArt(d, x, y, w, h) {   // what is on a working screen
    return '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" rx="8" fill="url(#' + d + 'screen)"/>' +
      '<g class="a-on"><circle cx="' + (x + w * 0.72) + '" cy="' + (y + h * 0.36) + '" r="' + h * 0.17 + '" fill="#E83C7E" opacity=".85"/>' +
      '<path d="M' + x + ' ' + (y + h * 0.74) + 'l' + w * 0.2 + ' ' + (-h * 0.22) + ' ' + w * 0.14 + ' ' + h * 0.12 + ' ' + w * 0.22 + ' ' + (-h * 0.3) + ' ' + w * 0.24 + ' ' + h * 0.3 + ' ' + w * 0.2 + ' ' + (-h * 0.12) + 'V' + (y + h - 8) + 'a8 8 0 0 1-8 8H' + (x + 8) + 'a8 8 0 0 1-8-8z" fill="#2A1746"/>' +
      '<path d="M' + x + ' ' + (y + h * 0.86) + 'l' + w * 0.3 + ' ' + (-h * 0.14) + ' ' + w * 0.3 + ' ' + h * 0.1 + ' ' + w * 0.4 + ' ' + (-h * 0.16) + 'V' + (y + h - 8) + 'a8 8 0 0 1-8 8H' + (x + 8) + 'a8 8 0 0 1-8-8z" fill="#170D2A"/></g>' +
      '<g class="a-bad" fill="none"><path d="M' + (x + w * 0.3) + ' ' + y + 'v' + h + 'M' + (x + w * 0.36) + ' ' + y + 'v' + h + '" stroke="#34D399" stroke-width="2"/><path d="M' + (x + w * 0.62) + ' ' + y + 'v' + h + '" stroke="#FF6FA5" stroke-width="4"/><path d="M' + x + ' ' + (y + h * 0.4) + 'h' + w + '" stroke="#60A5FA" stroke-width="2"/></g>';
  }
  function laptop() {
    var d = 'lp' + (++n) + '-', keys = '', r, c;
    for (r = 0; r < 4; r++) for (c = 0; c < 13; c++) keys += '<rect x="' + (122 + c * 24.6 - r * 5 + r * 0) + '" y="' + (392 + r * 17) + '" width="' + (21 + r * 0.8) + '" height="12" rx="2.5"/>';
    return svg('art-laptop', 560, 560, defs(d) +
      '<ellipse class="a-under" cx="280" cy="516" rx="260" ry="24" fill="url(#' + d + 'glow)"/>' +
      '<g data-part="wifi" fill="none" stroke="#FF7DAE" stroke-width="7" stroke-linecap="round" class="a-extra"><path d="M250 40a44 44 0 0 1 60 0M232 20a70 70 0 0 1 96 0"/><circle cx="280" cy="58" r="3"/></g>' +
      '<g data-part="screen"><rect x="92" y="78" width="376" height="272" rx="18" fill="url(#' + d + 'case)" stroke="#4A4A58" stroke-width="1.2"/>' + screenArt(d, 108, 94, 344, 236) + '</g>' +
      '<g data-part="base"><path d="M92 352h376l56 126a14 14 0 0 1-13 20H49a14 14 0 0 1-13-20z" fill="url(#' + d + 'metal)" stroke="#5A5A6A"/><path d="M36 480a14 14 0 0 0 13 26h462a14 14 0 0 0 13-26z" fill="#15151C"/><rect x="96" y="346" width="368" height="10" rx="5" fill="#0C0C11"/></g>' +
      '<g data-part="vents"><path d="M150 366h110M150 373h110M300 366h110M300 373h110" stroke="#0C0C11" stroke-width="3" stroke-dasharray="9 4"/><g class="a-heat" fill="none" stroke="#FB923C" stroke-width="5" stroke-linecap="round"><path d="M62 330q-14-16 0-32t0-32M498 330q14-16 0-32t0-32"/></g></g>' +
      '<g data-part="keyboard"><path d="M118 384h324l22 78H96z" fill="#0F0F15"/><g fill="#2B2B37">' + keys + '</g><path class="a-light" d="M96 462h368" stroke="url(#' + d + 'ring)" stroke-width="2"/><g class="a-drop" fill="#60A5FA"><path d="M250 398c14 20 22 30 22 42a22 22 0 0 1-44 0c0-12 8-22 22-42z"/><path d="M308 424c7 10 11 15 11 21a11 11 0 0 1-22 0c0-6 4-11 11-21z" opacity=".8"/></g></g>' +
      '<g data-part="battery"><rect x="216" y="468" width="128" height="26" rx="6" fill="#1D1D26" stroke="#5A5A6A"/><g class="a-batt"><rect x="222" y="473" width="26" height="16" rx="3" fill="#F97066"/><path d="M344 476h5v10h-5" fill="#5A5A6A"/></g></g>');
  }
  function monitor() {
    var d = 'mo' + (++n) + '-';
    return svg('art-monitor', 560, 500, defs(d) +
      '<ellipse class="a-under" cx="280" cy="474" rx="210" ry="20" fill="url(#' + d + 'glow)"/>' +
      '<path d="M244 352h72l10 96h-92z" fill="url(#' + d + 'metal)"/><rect x="176" y="444" width="208" height="16" rx="8" fill="#23232D" stroke="#5A5A6A"/>' +
      '<g data-part="screen"><rect x="40" y="40" width="480" height="318" rx="20" fill="url(#' + d + 'case)" stroke="#4A4A58" stroke-width="1.2"/>' + screenArt(d, 54, 54, 452, 276) +
      '<g class="a-crack" fill="none" stroke="#F5F5F7" stroke-width="2"><path d="M356 124l-46 38 14 34-58 30M310 162l-52-20M324 196l54 32-8 42M356 124l34 40 48 6M356 124l-6-70"/></g><circle class="a-light" cx="490" cy="344" r="3.5" fill="#34D399"/></g>');
  }
  function other() {
    var d = 'ot' + (++n) + '-';
    return svg('art-other', 560, 460, defs(d) +
      '<ellipse class="a-under" cx="280" cy="430" rx="250" ry="22" fill="url(#' + d + 'glow)"/>' +
      '<g data-part="printer"><path d="M112 150h176v-90a8 8 0 0 0-8-8H120a8 8 0 0 0-8 8z" fill="#FBFAF6"/><path d="M134 80h110M134 98h84" stroke="#C9C4BC" stroke-width="4"/><rect x="50" y="146" width="300" height="176" rx="22" fill="url(#' + d + 'metal)" stroke="#5A5A6A"/><rect x="84" y="236" width="232" height="26" rx="8" fill="#0C0C11"/><path d="M100 250h200v118a6 6 0 0 1-6 6H106a6 6 0 0 1-6-6z" fill="#FBFAF6"/><path d="M124 292h120M124 310h92M124 328h110" stroke="#C9C4BC" stroke-width="4"/><circle class="a-light" cx="316" cy="180" r="6" fill="#34D399"/><rect x="84" y="172" width="70" height="16" rx="5" fill="#0C0C11"/></g>' +
      '<g data-part="router"><path d="M400 262V120M496 262V120" stroke="#3B3B47" stroke-width="12" stroke-linecap="round"/><rect x="368" y="258" width="162" height="74" rx="18" fill="url(#' + d + 'metal)" stroke="#5A5A6A"/><g class="a-light" fill="#FF7DAE"><circle cx="396" cy="296" r="5"/><circle cx="416" cy="296" r="5"/><circle cx="436" cy="296" r="5"/></g><g fill="none" stroke="#E83C7E" stroke-width="6" stroke-linecap="round"><path d="M424 88a36 36 0 0 1 48 0M408 66a62 62 0 0 1 80 0"/></g></g>');
  }

  // The part of the drawing each answer is about, and how it should behave.
  var LIGHT = {
    pc: { no_power: ['psu', 'off'], no_display: ['gpu', 'flicker'], random_restart: ['psu', 'flicker'], bsod: ['ram', 'blink'], slow: ['ssd', 'drag'], overheating: ['cooler', 'hot'], noisy_fans: ['fans', 'fast'],
      wont_boot_os: ['ssd', 'blink'], game_crash: ['gpu', 'flicker'], no_internet: ['net', 'blink'], upgrade_request: ['gpu ram ssd', ''], cleaning_maintenance: ['fans cooler', ''], general_checkup: ['', ''] },
    laptop: { no_power: ['base screen', 'off'], laptop_screen: ['screen', 'lines'], laptop_battery: ['battery', 'batt'], laptop_keyboard: ['keyboard', ''], slow: ['screen', 'drag'], overheating: ['vents base', 'hot'], wont_boot_os: ['screen', 'blink'],
      liquid_spill: ['keyboard', 'spill'], wifi_issue: ['wifi', 'blink'], upgrade_request: ['base', ''], general_checkup: ['', ''] },
    monitor: { no_display: ['screen', 'off'], monitor_issue: ['screen', 'lines'], physical_damage: ['screen', 'crack'], general_checkup: ['', ''] },
    other: { printer_setup: ['printer', ''], network_setup: ['router', ''], new_installation: ['', ''], data_recovery: ['', ''], general_checkup: ['', ''] },
    part: { gpu: 'gpu', ssd: 'ssd', ram: 'ram', psu: 'psu', motherboard: 'board net', cpu: 'cooler', cooler: 'cooler fans', other: '' }
  };
  // parts: "gpu ram"; fx: "hot off …" ('' for none)
  function light(root, parts, fx) {
    var el = root && (root.matches && root.matches('svg.art') ? root : root.querySelector('svg.art'));
    if (!el) return;
    var on = String(parts || '').split(' ').filter(Boolean);
    el.classList.toggle('picked', on.length > 0);
    el.setAttribute('data-fx', fx || '');
    [].forEach.call(el.querySelectorAll('[data-part]'), function (g) { g.classList.toggle('lit', on.indexOf(g.getAttribute('data-part')) !== -1); });
  }
  function lightFor(root, device, keys) {
    var map = LIGHT[device] || {}, parts = [], fx = [];
    (keys || []).forEach(function (k) { var m = map[k]; if (m) { parts.push(m[0]); if (m[1]) fx.push(m[1]); } });
    light(root, parts.join(' '), fx.join(' '));
  }
  global.NeoArt = { pc: pc, laptop: laptop, monitor: monitor, other: other, light: light, lightFor: lightFor, LIGHT: LIGHT };
})(window);
