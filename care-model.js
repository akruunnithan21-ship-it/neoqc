/*
  Neo Service — the Customer desk model (owner, 28 Nov 2026: an edition for the
  customer success head, "the contact point from customer to the shop, they
  need accurate details and status of each and every step").

  PURE: no DOM, no Supabase, no clock of its own (pass `now`). care.js draws
  what this returns; tests/care-model.test.js runs it in Node.

  One CASE is one piece of work the customer may ask about: a build, a service
  ticket or an RMA part. Cases are grouped into CUSTOMERS by phone number.
  Two customers are never merged by name alone: a wrong merge would read one
  person's ticket out to another.

  Who goes on the call list (owner's rule: every step + 2 days):
    - the case reached a step the customer has not been told about;
    - nothing was said for RULE.quietDays while it is open, unless a later
      update was agreed with the customer;
    - something is ready, late, waiting for their answer, or we promised to
      call back.
  Every reason says why in words; nothing is on the list without one.

  What was told comes from the contact log (server v2.15, customer_contacts).
  A WhatsApp that was opened does not count: it may never have been sent.
  A contact stores the step the case was at (`stage_key`), so "moved on since"
  compares steps and never guesses from dates.

  Wording rule: `say` is spoken to the customer. It never names a distributor,
  a price or a technician's private note. `staff` is for our own eyes.
*/
(function (global) {
  'use strict';

  var MIN = 60000, HOUR = 3600000, DAY = 86400000;
  var RULE = {
    quietDays: 2,          // at least one update every 2 days while open
    newHours: 24,          // a case this fresh is not "never told" yet
    retryHours: 2,         // after "no answer", give it this long
    doneBuildDays: 7       // a finished build stays on the desk this long
  };
  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

  // ── small helpers ─────────────────────────────────────────────────────────
  function has(o, k) { return !!o && Object.prototype.hasOwnProperty.call(o, k); }
  function trim(v) { return v == null ? '' : String(v).trim(); }
  function ms(v) { if (v == null || v === '') return null; var t = v instanceof Date ? v.getTime() : Date.parse(v); return isNaN(t) ? null : t; }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : (many || one + 's')); }
  function first(s) { return trim(s).split(/\s+/)[0] || ''; }
  function fmtDate(t, now) {
    if (t == null) return '';
    var d = new Date(t);
    var y = now != null && new Date(now).getFullYear() !== d.getFullYear() ? ' ' + d.getFullYear() : '';
    return WD[d.getDay()] + ' ' + d.getDate() + ' ' + MON[d.getMonth()] + y;
  }
  function fmtTime(t) {
    var d = new Date(t), h = d.getHours(), m = d.getMinutes();
    return (h % 12 || 12) + ':' + (m < 10 ? '0' : '') + m + (h < 12 ? ' am' : ' pm');
  }
  function fmtWhen(t, now) { return t == null ? '' : fmtDate(t, now) + ', ' + fmtTime(t); }
  function fmtAgo(dur) {
    if (dur < 0) dur = 0;
    if (dur < HOUR) return Math.max(1, Math.round(dur / MIN)) + ' min';
    if (dur < DAY) return plural(Math.round(dur / HOUR), 'hour');
    return plural(Math.floor(dur / DAY), 'day');
  }
  function sameDay(a, b) { return new Date(a).toDateString() === new Date(b).toDateString(); }

  // A promise is a DAY: it is kept until that day is over, and lateness is
  // counted in calendar days.
  function dayEnd(t) {
    if (t == null) return null;
    var d = new Date(t);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59).getTime();
  }
  function daysOver(promised, now) {
    var a = new Date(promised), b = new Date(now);
    return Math.max(0, Math.round((new Date(b.getFullYear(), b.getMonth(), b.getDate()) - new Date(a.getFullYear(), a.getMonth(), a.getDate())) / DAY));
  }
  // A staff field holds a name or an email; people read names.
  function person(v) { var s = trim(v); return s.indexOf('@') > 0 ? s.slice(0, s.indexOf('@')) : s; }

  // ── the contact log ───────────────────────────────────────────────────────
  var CHANNELS = { call: 'Phone call', whatsapp: 'WhatsApp', in_person: 'In person', sms: 'SMS', email: 'Email' };
  var OUTCOMES = {
    told: 'Told them',
    asked: 'They contacted us',
    no_answer: 'No answer',
    opened: 'WhatsApp opened (not confirmed sent)'
  };
  function refKey(kind, id) { return kind + ':' + id; }
  function indexContacts(list) {
    var by = {};
    (list || []).forEach(function (c) {
      if (!c || !c.kind || c.ref_id == null) return;
      var k = refKey(c.kind, c.ref_id);
      (by[k] = by[k] || []).push(c);
    });
    Object.keys(by).forEach(function (k) { by[k].sort(function (a, b) { return (ms(b.at) || 0) - (ms(a.at) || 0); }); });
    return by;
  }
  // "They contacted us" is told too: the dialog asks what we told them. An opened
  // WhatsApp is not (1.18.0 took it for told): it may never have been sent. Nor
  // is an outcome we don't know: dropping someone off the list is the worse mistake.
  var TOLD = { told: true, asked: true };
  function isTold(c) { return !!c && has(TOLD, c.outcome); }
  // WhatsApp opened since they were last told: the newest, or null.
  function openedSince(list, toldAt) {
    for (var i = 0; i < list.length; i++) {
      var at = ms(list[i].at) || 0;
      if (toldAt != null && at <= toldAt) return null;
      if (list[i].outcome === 'opened') return at;
    }
    return null;
  }

  // ── SERVICE ───────────────────────────────────────────────────────────────
  // Steps the customer already knows about (they said yes; they are watching
  // the technician work): moving there is not news.
  var QUIET_SERVICE = { approved: true, en_route: true, on_site: true, in_session: true, closed: true };
  // How a device is said aloud: "Desktop — Intel i5, MSI B660" is "Desktop".
  // The full label stays on the screen.
  function spoken(label) {
    var s = trim(label);
    var cut = trim(s.split(/\s+[—–-]\s+|\s*\(/)[0]);
    return cut.length > 2 ? cut : s;
  }
  function thing(job) { return spoken(job.device_label) || 'device'; }
  function sayService(job, M, now) {
    var d = 'your ' + thing(job).replace(/^your\s+/i, '');
    var type = M && M.typeOf ? M.typeOf(job) : (job.service_type || 'in_store');
    var D = d.charAt(0).toUpperCase() + d.slice(1);
    var vs = ms(job.visit_start);
    switch (job.stage) {
      case 'logged':
        if (type === 'on_site') return 'We have your request for a visit and are fixing a time.';
        if (type === 'remote') return 'We have your request for remote support and are fixing a time.';
        return 'We have your request. ' + D + ' is not with us yet.';
      case 'received': return D + ' is with us and is waiting for a technician to start.';
      case 'diagnosing': return 'We are finding the fault in ' + d + '.';
      case 'quoted': return 'We have sent you the quote for ' + d + ' and are waiting for your go-ahead.';
      case 'approved': return 'You approved the work. ' + D + ' is queued for the bench.';
      case 'parts_to_order': return D + ' needs a part and we are sourcing it.';
      case 'parts_on_order': return 'The part for ' + d + ' is ordered. We are waiting for it to arrive.';
      case 'rma_raised': return 'We have raised a warranty claim for a part of ' + d + '.';
      case 'at_vendor': return 'The part from ' + d + ' is with the manufacturer under warranty.';
      case 'back_from_vendor': return 'The part from ' + d + ' is back with us from the manufacturer.';
      case 'in_service': return D + ' is being repaired.';
      case 'verifying': return 'The work is done. We are testing ' + d + ' before we return it.';
      case 'scheduled': return vs != null && vs > now ? 'Your visit is booked for ' + fmtWhen(vs, now) + '.' : 'Your visit is booked.';
      case 'session_booked': return vs != null && vs > now ? 'Your remote session is booked for ' + fmtWhen(vs, now) + '.' : 'Your remote session is booked.';
      case 'en_route': return 'Our technician is on the way to you.';
      case 'on_site': return 'Our technician is with you.';
      case 'in_session': return 'The remote session is going on.';
      case 'work_done': return 'The work is done. Is anything still wrong?';
      case 'resolved': return 'We fixed it remotely. Is anything still wrong?';
      case 'revisit_needed': return 'A follow-up visit is needed. We are fixing a time.';
      case 'ready':
        if (type === 'on_site' || type === 'remote') return 'The work on your request is complete.';
        if (job.outcome === 'unrepairable') return 'We could not repair ' + d + '. It is ready to collect.';
        if (job.outcome === 'declined') return D + ' is ready to collect, without the repair, as you decided.';
        if (job.outcome === 'no_fault_found') return 'We found no fault in ' + d + '. It is ready to collect.';
        if (job.outcome === 'returned_rma_pending') return D + ' is ready to collect. The part under warranty will follow.';
        return D + ' is ready to collect.';
      case 'closed': return (M && M.OUTCOMES && M.OUTCOMES[job.outcome]) || 'This ticket is closed.';
    }
    var lab = M && M.customerLabel ? M.customerLabel(job) : '';
    return lab ? lab + '.' : 'It is in progress.';
  }

  function serviceCase(job, ctx) {
    var M = ctx.M, now = ctx.now;
    var units = (ctx.units || []).filter(function (u) { return u && u.service_job_id === job.id; });
    var tv = { ball: M.ballOf(job.stage), risk: M.serviceRisk(job, now), sentence: M.waitingSentence(job), unit: null };
    try { if (M.ticketWithUnits) tv = M.ticketWithUnits(job, units, ctx.vendorsById || {}, now); } catch (e) { /* the plain view stands */ }
    var s = M.stepsFor(job);
    var closed = job.stage === 'closed';
    var sub = !closed && s.current >= 0 && s.steps[s.current].stages.length > 1 ? M.staffLabel(job.stage) : '';
    var promised = dayEnd(ms(job.promised_at));
    var vs = ms(job.visit_start);
    var type = M.typeOf ? M.typeOf(job) : 'in_store';
    var items = (ctx.itemsByJob && ctx.itemsByJob[job.id]) || [];
    var staffLine = tv.unit ? tv.sentence : M.staffLabel(job.stage);
    return {
      kind: 'service', id: job.id, code: trim(job.public_code), row: job,
      customer: trim(job.customer_name), phone: trim(job.customer_phone),
      what: trim(job.device_label) || 'Service ticket',
      typeLabel: type !== 'in_store' && M.typeLabel ? M.typeLabel(type) : '',
      asked: trim(job.reported_fault),
      open: !closed,
      stageKey: job.stage, stageLabel: M.staffLabel(job.stage),
      quiet: has(QUIET_SERVICE, job.stage),
      atStart: s.current <= 0,
      steps: s.steps.map(function (st, i) {
        return { label: st.label, full: st.label, stages: st.stages, state: closed || i < s.current ? 'done' : i === s.current ? 'now' : 'todo', sub: i === s.current ? sub : '' };
      }),
      current: s.current,
      say: sayService(job, M, now),
      staff: staffLine,
      ball: tv.ball, stepRisk: tv.risk,
      who: trim(job.assignee), whoEmpty: 'No technician yet',
      cameIn: ms(job.received_at) || ms(job.created_at),
      since: ms(job.stage_since) || ms(job.created_at),
      promised: promised, promiseKind: 'promised',
      visit: vs != null && vs > now - 12 * HOUR ? vs : null,
      ready: job.stage === 'ready',
      answer: job.stage === 'quoted' ? 'their yes on the quote'
            : (job.stage === 'work_done' || job.stage === 'resolved') ? 'them to say if anything is still wrong'
            : (tv.ball === 'customer' && job.stage !== 'ready') ? 'their answer' : '',
      urgent: job.priority === 'urgent' || job.priority === 'high',
      unitCodes: units.map(function (u) { return u.public_code; }).filter(Boolean),
      search: [job.device_serial, job.device_label, job.reported_fault].concat(items.map(function (i) { return [i.label, i.serial].join(' '); })).join(' ')
    };
  }

  // ── RMA ───────────────────────────────────────────────────────────────────
  function rmaThing(u, M) {
    return spoken([trim(u.brand), trim(u.model)].filter(Boolean).join(' ')) || (M && M.itemKindLabel ? M.itemKindLabel(u.kind).toLowerCase() : 'part');
  }
  // The shop's own stock has no customer behind it.
  function isShopStock(intake, u) {
    return !trim(u.owner_phone) && !!intake && (trim(intake.source) === 'stock' || trim(intake.sender_kind) === 'shop');
  }
  function rmaStageKey(u, rs) {
    return [rs.current, rs.failed, u.stage === 'with_vendor' ? (u.vendor_progress || '') : '',
            u.stage === 'customer_decision' || u.stage === 'ready_to_return' || u.stage === 'returning' || u.stage === 'awaiting_docs' ? u.stage : ''].join('|');
  }
  function sayRma(u, rs, M, now) {
    var t = rmaThing(u, M);
    var maker = trim(u.brand) || 'the manufacturer';
    var Maker = maker.charAt(0).toUpperCase() + maker.slice(1);
    var back = ms(u.expected_back_at);
    var backText = back != null ? ' Expected back by ' + fmtDate(back, now) + '.' : '';
    if (u.stage === 'closed') return (M.RMA_DISPOSITIONS && M.RMA_DISPOSITIONS[u.disposition] ? M.RMA_DISPOSITIONS[u.disposition] : 'This claim is closed') + '.';
    if (rs.failed === 1 && u.stage !== 'ready_to_return' && u.stage !== 'returning') return 'We tested your ' + t + ' and found no fault, so there is nothing to claim under warranty.';
    if (rs.failed === 2 && u.stage !== 'ready_to_return' && u.stage !== 'returning') {
      var why = { out_of_warranty: 'the warranty has ended', physical_damage: 'it has physical damage', tampered: 'the warranty sticker or serial label is damaged or missing', invoice_missing: 'the purchase invoice is missing' }[u.verify_problem];
      return 'Your ' + t + ' cannot go under warranty' + (why ? ': ' + why : '') + '. We can offer a paid repair or a replacement.';
    }
    switch (u.stage) {
      case 'logged': return 'We are expecting your ' + t + '. It has not reached us yet.';
      case 'with_tech': return 'Your ' + t + ' is with our technician and is coming to the shop.';
      case 'received':
      case 'testing':
        return u.check_result === 'fault_confirmed'
          ? 'We confirmed the fault in your ' + t + ' and are checking the bill and the warranty.'
          : 'We have your ' + t + ' and are checking the fault before the claim.';
      case 'awaiting_docs':
        return u.verify_problem === 'invoice_missing'
          ? 'We need the purchase invoice for your ' + t + ' to claim the warranty.'
          : 'We need a document or your approval to go ahead with the claim for your ' + t + '.';
      case 'ready_to_ship': return 'Your ' + t + ' passed our warranty check. The claim is being submitted to ' + maker + '.';
      case 'with_vendor':
        if (u.vendor_ready_at) return u.vendor_ready_via === 'courier'
          ? 'Your ' + t + ' is on its way back to us from ' + maker + '’s service centre.'
          : 'Your ' + t + ' is ready at ' + maker + '’s service centre and we are collecting it.';
        if (u.vendor_accepted_at) {
          var p = { in_repair: 'It is being repaired.', awaiting_stock: 'They are waiting for a replacement to come into stock.',
                    model_change: 'The same model is not available, so they have offered an equal model.',
                    credit_note: 'They will settle it with a credit note.' }[u.vendor_progress] || '';
          return Maker + ' accepted the claim for your ' + t + '.' + (p ? ' ' + p : '') + backText;
        }
        return 'Your ' + t + ' is submitted to ' + maker + '. We are waiting for them to accept the claim.' + backText;
      case 'back_from_vendor': {
        var r = { replaced: Maker + ' replaced it.', repaired: Maker + ' repaired it.', credit_note: Maker + ' settled it by credit.', rejected: Maker + ' did not accept the claim.', lost: Maker + ' could not return it.' }[u.vendor_result] || '';
        return 'Your ' + t + ' is back with us.' + (r ? ' ' + r : '') + (rs.failed < 0 ? ' We are testing it now.' : '');
      }
      case 'customer_decision': return 'We need your decision on your ' + t + (u.vendor_result === 'rejected' ? ': ' + maker + ' did not accept the claim.' : '.');
      case 'ready_to_return':
        if (u.return_confirmed === false) return 'Your ' + t + ' is ready. Tell us if you will collect it or want it sent.';
        if (u.return_method === 'courier') return 'Your ' + t + ' is being packed and will be couriered to you.';
        if (u.return_method === 'with_device') return 'Your ' + t + ' is being fitted back in your device.';
        return 'Your ' + t + ' is ready to collect.';
      case 'returning': return 'Your ' + t + ' is on its way to you' + (trim(u.return_awb) ? ' with ' + (trim(u.return_courier) || 'the courier') + ', AWB ' + trim(u.return_awb) : '') + '.';
    }
    return 'The claim for your ' + t + ' is in progress.';
  }
  function rmaCase(u, ctx) {
    var M = ctx.M, now = ctx.now;
    var intake = (ctx.intakesById && ctx.intakesById[String(u.intake_id)]) || null;
    if (isShopStock(intake, u)) return null;
    var v = (ctx.vendorsById && u.vendor_id != null && ctx.vendorsById[String(u.vendor_id)]) || null;
    var rs = M.rmaStepsFor(u);
    var ownOwner = !!trim(u.owner_phone);
    // A part our own technician brought in: the sender is staff, never the customer.
    var sender = intake && trim(intake.sender_kind) !== 'our_tech' ? intake : null;
    var closed = u.stage === 'closed';
    var ball = M.rmaBallOf(u);
    var atCentre = u.stage === 'with_vendor';
    var sinceAt = atCentre ? (ms(u.vendor_ready_at) || ms(u.vendor_accepted_at) || ms(u.submitted_at) || ms(u.stage_since))
      : (u.stage === 'received' || u.stage === 'testing') ? (ms(u.checked_at) || ms(u.stage_since)) : ms(u.stage_since);
    var decided = u.return_confirmed !== false;
    var collect = u.stage === 'ready_to_return' && (!decided || (u.return_method || 'collect') === 'collect');
    var facts = [ms(intake && intake.received_at) || ms(u.created_at), ms(u.checked_at), ms(u.verified_at), ms(u.submitted_at), ms(u.vendor_accepted_at), ms(u.vendor_ready_at),
                 rs.current === 6 ? ms(u.stage_since) : null, ms(u.closed_at)];
    var bys = [intake && (intake.created_by_name || intake.created_by_email), u.checked_by, u.verified_by, u.submitted_by, '', '', '', u.closed_by];
    var toCollect = atCentre && !!u.vendor_ready_at && u.vendor_ready_via !== 'courier';
    var job = ctx.jobsById && u.service_job_id ? ctx.jobsById[u.service_job_id] : null;
    return {
      kind: 'rma', id: u.id, code: trim(u.public_code), row: u,
      customer: ownOwner ? trim(u.owner_name) || 'Customer' : trim((sender && sender.sender_name) || u.owner_name || (job && job.customer_name)),
      phone: trim(u.owner_phone || (sender && sender.sender_phone) || (job && job.customer_phone)),
      via: ownOwner && sender && trim(sender.sender_name) && trim(sender.sender_phone) !== trim(u.owner_phone) ? trim(sender.sender_name) : '',
      what: [M.itemKindLabel ? M.itemKindLabel(u.kind) : '', [u.brand, u.model].filter(Boolean).join(' ')].filter(Boolean).join(' · ') || 'Warranty part',
      typeLabel: '', asked: trim(u.fault),
      open: !closed,
      stageKey: rmaStageKey(u, rs), stageLabel: rs.failed >= 0 && !closed ? rs.why + (rs.sub ? ': ' + rs.sub : '') : rs.steps[rs.current].label + (rs.sub ? ': ' + rs.sub : ''),
      quiet: closed, atStart: rs.current === 0 || (u.stage === 'received' && !u.check_result),
      steps: rs.steps.map(function (st, i) {
        var state = rs.states[i];
        return { label: st.label, full: st.full, state: state, at: state === 'todo' || state === 'skipped' ? null : facts[i], by: state === 'todo' ? '' : person(bys[i]), sub: state === 'failed' ? rs.why : state === 'now' ? rs.sub : '' };
      }),
      current: rs.current, failed: rs.failed,
      say: sayRma(u, rs, M, now),
      staff: M.rmaStaffLabel(u.stage) + (v && atCentre ? ' at ' + (v.name || v.public_name) : '') + (trim(u.vendor_rma_no) ? ' · no. ' + trim(u.vendor_rma_no) : ''),
      ball: ball, stepRisk: M.rmaRisk(u, now, v),
      who: trim(u.handler_name), whoEmpty: 'No coordinator yet',
      cameIn: ms(intake && intake.received_at) || ms(u.created_at),
      since: sinceAt || ms(u.created_at),
      promised: atCentre ? dayEnd(ms(u.expected_back_at)) : null, promiseKind: toCollect ? 'collect' : 'expected',
      visit: null, noDateOwed: !atCentre,
      ready: collect,
      answer: u.stage === 'awaiting_docs' ? (u.verify_problem === 'invoice_missing' ? 'the purchase invoice' : 'a document or their approval')
            : u.stage === 'customer_decision' ? 'their decision'
            : (u.stage === 'ready_to_return' && !decided) ? 'how it goes back to them'
            : (rs.failed === 1 || rs.failed === 2) && !closed && u.stage !== 'ready_to_return' && u.stage !== 'returning' ? 'their decision after the claim stopped' : '',
      urgent: false,
      unitCodes: [], linkedJob: u.service_job_id || null, holds: !!u.holds_ticket, linkedCode: job ? trim(job.public_code) : '',
      search: [u.serial, u.replacement_serial, u.vendor_rma_no, u.invoice_no, u.fault, job && job.public_code].filter(Boolean).join(' ')
    };
  }

  // ── BUILDS ────────────────────────────────────────────────────────────────
  // The steps are build-summary.js's own (Booked → Parts → Assembly → QC checks
  // → Stress test → Done); the caller passes its view so there is one rule.
  var BUILD_STEPS = ['Booked', 'Parts', 'Assembly', 'QC checks', 'Stress test', 'Done'];
  function sayBuild(t, cur) {
    if (t.status === 'completed' && t.handedOverAt) return 'Your PC was handed over to you.';
    if (t.status === 'completed') return 'Your PC has passed every check and is ready.';
    if (t.status === 'awaiting') return 'We are waiting for some parts of your PC to arrive.';
    if (t.status === 'building') return 'Your PC is being assembled.';
    if (t.status === 'waiting_qc') return 'Your PC is built and is waiting for its quality checks.';
    if (t.status === 'qc_testing') return cur >= 5 ? 'Your PC has passed its checks and is being closed.' : cur === 4 ? 'Your PC passed its quality checks and is being stress tested.' : 'Your PC is going through its quality checks.';
    return 'Your PC order is booked. The build starts once the parts are together.';
  }
  function buildCase(t, ctx) {
    var now = ctx.now;
    var view = ctx.buildView ? ctx.buildView(t) : null;
    var cur = view ? view.cur : (t.status === 'completed' ? 6 : t.status === 'awaiting' ? 1 : t.status === 'building' ? 2 : t.status === 'waiting_qc' ? 3 : t.status === 'qc_testing' ? 3 : 0);
    var labels = (view && view.labels) || BUILD_STEPS;
    var done = t.status === 'completed';
    var doneAt = ms(t.completedAt);
    // A finish time in the future is a wrong clock or a typed date: never later than now.
    if (doneAt != null && doneAt > now) doneAt = now;
    var handed = done ? ms(t.handedOverAt) : null;
    var deskOpen = !handed && (!done || (doneAt != null && now - doneAt < RULE.doneBuildDays * DAY));
    var step = Math.min(cur, labels.length - 1);
    var reached = buildTimes(t, doneAt);
    var sp = t.specs || {};
    var serials = t.serials && typeof t.serials === 'object' ? Object.keys(t.serials).map(function (k) { return t.serials[k]; }) : [];
    return {
      kind: 'build', id: t.id, code: String(t.id || '').slice(-6).toUpperCase(), row: t,
      customer: trim(t.customerName), phone: trim(t.customerPhone),
      what: 'New PC' + (sp.cpu || sp.gpu ? ' · ' + [sp.cpu, sp.gpu].filter(Boolean).join(', ') : ''),
      typeLabel: '', asked: '',
      open: deskOpen, finished: done, handedOver: handed,
      stageKey: String(cur), stageLabel: labels[step],
      quiet: false, atStart: cur === 0,
      steps: labels.map(function (l, i) {
        var state = i < cur ? 'done' : i === cur ? 'now' : 'todo';
        return { label: l, full: l, state: state, at: state === 'todo' ? null : reached[i] || null, by: i === 2 && state !== 'todo' ? trim(t.technician) : '', sub: view && view.subs ? view.subs[i] || '' : '' };
      }),
      current: cur,
      say: sayBuild(t, cur),
      staff: view && view.now ? view.now : '',
      ball: done ? 'customer' : 'shop', stepRisk: 0,
      who: trim(t.technician), whoEmpty: 'No technician yet',
      cameIn: ms(t.createdAt),
      since: done ? doneAt : buildStepSince(t, cur) || ms(t.updatedAt) || ms(t.createdAt),
      promised: done ? null : dayEnd(ms(t.deadline)), promiseKind: 'promised',
      visit: null,
      ready: done, answer: '', urgent: false, unitCodes: [],
      closedWord: handed ? 'Handed over' : 'Finished',
      search: [sp.cpu, sp.gpu, sp.motherboard, sp.mobo, sp.case].concat(serials.map(function (x) { return typeof x === 'string' ? x : ''; })).filter(Boolean).join(' ')
    };
  }
  // When a build reached each step, from its own log and its recorded times.
  var BUILD_LABELS = { 'awaiting components': 1, 'build commenced': 2, 'awaiting qc': 3, 'qc stress testing': 3, 'qc and testing': 3, 'qc pass / completed': 5, 'completed': 5 };
  function buildTimes(t, doneAt) {
    var out = [ms(t.createdAt), null, null, null, null, doneAt];
    var log = t.diagnostics && Array.isArray(t.diagnostics.eventLog) ? t.diagnostics.eventLog : [];
    log.slice().sort(function (a, b) { return (ms(a && a.timestamp) || 0) - (ms(b && b.timestamp) || 0); }).forEach(function (e) {
      var m = /status changed:.*→\s*"?([^"]+?)"?\s*$/i.exec(String((e && e.event) || ''));
      var i = m ? BUILD_LABELS[m[1].trim().toLowerCase()] : null;
      if (i != null && out[i] == null) out[i] = ms(e.timestamp);
    });
    var v = (t.specs && t.specs.__verify) || {};
    if (out[2] == null) out[2] = ms(v.buildStartedAt);
    if (out[4] == null) out[4] = ms(t.stressSignedOffAt);
    return out;
  }
  // The last status change the build's own log recorded.
  function buildStepSince(t) {
    var log = t.diagnostics && Array.isArray(t.diagnostics.eventLog) ? t.diagnostics.eventLog : [];
    var best = null;
    log.forEach(function (e) {
      if (!e || !/status/i.test(String(e.event || ''))) return;
      var at = ms(e.timestamp);
      if (at != null && (best == null || at > best)) best = at;
    });
    return best;
  }

  // ── why a case is on the call list ────────────────────────────────────────
  // reasons: [{ key, rank, tone: 'red'|'amber'|'pink'|'blue', text }], loudest first.
  // linked: contacts about the service ticket an RMA part belongs to. A call
  // about the ticket counts as news about its part, so nobody is rung twice.
  // questions: asked for this customer (NeoQcData.questionsOf), any order.
  function applyContacts(c, list, now, rule, linked, questions) {
    rule = rule || RULE;
    var last = list[0] || null;
    var told = null;
    for (var i = 0; i < list.length; i++) { if (isTold(list[i])) { told = list[i]; break; } }
    c.contacts = list;
    c.last = last; c.lastTold = told;
    var other = null;
    for (i = 0; linked && i < linked.length; i++) { if (isTold(linked[i])) { other = linked[i]; break; } }
    if (other && told && (ms(told.at) || 0) >= (ms(other.at) || 0)) other = null;
    c.toldVia = other;                       // told through the ticket, later than about the part itself
    var toldAt = other ? ms(other.at) : told ? ms(told.at) : null;
    // Heard through the ticket since this step began: they are up to date.
    var viaCurrent = !!other && c.since != null && toldAt >= c.since;
    c.openedAt = openedSince(list, toldAt);  // WhatsApp opened, and nobody said it was sent
    var agreed = null;                       // the next update we promised
    for (i = 0; i < list.length; i++) { if (list[i].next_update_at) { agreed = ms(list[i].next_update_at); break; } if (isTold(list[i])) break; }
    c.nextUpdate = agreed;
    var moved = !viaCurrent && (other ? c.since != null && toldAt < c.since : !!told && trim(told.stage_key) !== '' && told.stage_key !== c.stageKey);
    c.moved = moved && !c.quiet;
    c.movedFrom = moved && told && !other ? trim(told.stage_label) : '';
    c.late = !!(c.promised != null && c.promised < now && c.open && !c.ready);
    // A date is owed while the work is ours or at the centre; not while we wait
    // for the customer, and not before an RMA part has been submitted.
    c.noPromise = !!(c.open && !c.ready && c.promised == null && c.visit == null && !c.answer && !c.noDateOwed);
    var quietFor = now - (toldAt != null ? toldAt : (c.cameIn || now));
    c.quietFor = quietFor;
    var fresh = now - (c.cameIn || now) < rule.newHours * HOUR;
    var waitAgreed = agreed != null && agreed > now;
    var overQuiet = toldAt != null && now - toldAt > rule.quietDays * DAY;
    var out = [];
    var add = function (key, rank, tone, text) { out.push({ key: key, rank: rank, tone: tone, text: text }); };

    // An answer that came back after they were last told is news for them.
    c.questions = (questions || []).slice().sort(function (a, b) { return (ms(b.asked_at) || 0) - (ms(a.asked_at) || 0); });
    c.asking = c.questions.filter(function (q) { return q.status === 'open' && !q.answer; }).length;
    var ans = null;
    c.questions.forEach(function (q) {
      var at = q.answer ? ms(q.answered_at) || ms(q.asked_at) : null;
      if (at != null && now - at < 14 * DAY && (toldAt == null || at > toldAt) && (!ans || at > ans.at)) ans = { at: at, text: trim(q.answer) };
    });
    c.answered = ans;
    if (c.open) {
      if (ans) add('answered', 85, 'pink', 'The workshop answered: “' + (ans.text.length > 90 ? ans.text.slice(0, 88).trim() + '…' : ans.text) + '”');
      var toldThis = viaCurrent || (!!told && told.stage_key === c.stageKey);
      c.toldThis = toldThis;   // 1.23 — the list's "told / not told" says what this rule decided
      if (c.ready && !toldThis) add('ready', 100, 'red', rule.noLog ? (c.kind === 'build' ? 'PC finished' : 'Ready for the customer') : c.kind === 'build' ? 'PC finished, customer not told yet' : 'Ready, customer not told yet');
      else if (c.ready && overQuiet && !waitAgreed) add('ready_wait', 60, 'amber', 'Ready for ' + fmtAgo(now - (c.since || now)) + ', not collected');

      if (agreed != null && agreed <= now) {
        add('follow_up', 95, 'red', sameDay(agreed, now) ? 'You promised them an update today' : 'You promised them an update on ' + fmtDate(agreed, now));
      }
      // Lateness is cleared only by talking about this very job, after the day passed.
      var ownAt = told ? ms(told.at) : null;
      c.lateTold = !!(c.late && ownAt != null && ownAt > c.promised && now - ownAt <= rule.quietDays * DAY);
      if (c.late && !c.lateTold) {
        var by = plural(daysOver(c.promised, now), 'day');
        add('late', 90, 'red', c.promiseKind === 'collect' ? 'To collect from the centre by ' + fmtDate(c.promised, now) + ', ' + by + ' over'
          : c.promiseKind === 'expected' ? 'Expected back ' + fmtDate(c.promised, now) + ', ' + by + ' over' : 'Promised for ' + fmtDate(c.promised, now) + ', ' + by + ' late');
      }
      if (c.answer && !c.ready && (!toldThis || (overQuiet && !waitAgreed))) add('answer', 80, 'amber', 'Waiting for ' + c.answer);
      // No contact log on the server: say what can be known, and claim nothing
      // about who was told what.
      if (rule.noLog) {
        if (!c.ready && !c.quiet && !c.atStart && c.since != null && now - c.since < DAY) add('reached', 45, 'pink', 'Reached ' + c.stageLabel + ' ' + fmtAgo(now - c.since) + ' ago');
      } else {
      if (c.moved && !c.ready) add('moved', 70, 'pink', 'Moved on since you told them: ' + (c.movedFrom ? c.movedFrom + ' → ' : 'now ') + c.stageLabel);
      if (toldAt == null && !c.ready && !(fresh && c.atStart)) add('never', 65, 'pink', (list.some(function (x) { return x.outcome === 'no_answer'; }) ? 'Not reached yet since it came in (' : 'No update logged since it came in (') + fmtAgo(now - (c.cameIn || now)) + ')');
      if (!c.ready && !c.moved && overQuiet && !waitAgreed && !c.answer) add('quiet', 50, 'amber', 'Nothing said for ' + fmtAgo(now - toldAt));
      }
    }
    // No answer a moment ago: still on the list, but not at the top.
    if (out.length && last && last.outcome === 'no_answer' && now - (ms(last.at) || 0) < rule.retryHours * HOUR) {
      out.forEach(function (r) { r.rank -= 60; });
      c.noAnswerAt = ms(last.at);
      c.retryAt = (ms(last.at) || 0) + rule.retryHours * HOUR;
    }
    out.sort(function (a, b) { return b.rank - a.rank; });
    c.reasons = out;
    c.due = out.length > 0;
    c.score = out.length ? out[0].rank + (c.urgent ? 8 : 0) + Math.min(6, quietFor / DAY / 5) : 0;
    return c;
  }

  // ── everything at once ────────────────────────────────────────────────────
  // input: { jobs, items, units, intakes, vendors, builds, contacts, M, C,
  //          buildView, now, rule }
  function build(input) {
    var now = input.now || Date.now();
    var M = input.M;
    var byId = function (l) { var o = {}; (l || []).forEach(function (x) { if (x && x.id != null) o[String(x.id)] = x; }); return o; };
    var itemsByJob = {};
    (input.items || []).forEach(function (it) { if (it && it.job_id) (itemsByJob[it.job_id] = itemsByJob[it.job_id] || []).push(it); });
    var ctx = { M: M, now: now, units: input.units || [], vendorsById: byId(input.vendors), intakesById: byId(input.intakes),
                jobsById: byId(input.jobs), itemsByJob: itemsByJob, buildView: input.buildView };
    var contacts = indexContacts(input.contacts);
    var questions = {};
    (input.questions || []).forEach(function (q) { if (q) { var qk = refKey(q.kind, q.ref_id); (questions[qk] = questions[qk] || []).push(q); } });
    var cases = [];
    var push = function (c) { if (c) cases.push(applyContacts(c, contacts[refKey(c.kind, c.id)] || [], now, input.rule, c.linkedJob ? contacts[refKey('service', c.linkedJob)] : null, questions[refKey(c.kind, c.id)])); };
    (input.jobs || []).forEach(function (j) { if (j && M) { try { push(serviceCase(j, ctx)); } catch (e) { warn('ticket', j && j.public_code, e); } } });
    (input.units || []).forEach(function (u) { if (u && M) { try { push(rmaCase(u, ctx)); } catch (e) { warn('part', u && u.public_code, e); } } });
    (input.builds || []).forEach(function (t) { if (t && t.id) { try { push(buildCase(t, ctx)); } catch (e) { warn('build', t.id, e); } } });
    return { cases: cases, customers: group(cases, input.C), counts: count(cases) };
  }
  function warn(what, id, e) { try { console.warn('[care] ' + what + ' ' + id + ' left out:', e && e.message); } catch (x) { /* no console */ } }

  function normPhone(v, C) {
    if (C && C.normPhone) { var n = C.normPhone(v); return C.phoneOk && C.phoneOk(n) ? n : ''; }
    // 1.23 — without the catalog, the same steps as rma.js's copy of the rule
    // (00 dropped, 0 + 10 digits = an Indian number), so a customer's parts
    // and tickets still group under one number.
    var d = String(v == null ? '' : v).replace(/\D/g, '');
    if (d.slice(0, 2) === '00') d = d.slice(2);
    if (d.length === 10) return '91' + d;
    if (d.length === 11 && d.charAt(0) === '0') return '91' + d.slice(-10);
    return d.length >= 11 && d.length <= 15 ? d : '';
  }
  // One customer per phone number. Without a number, one per case: a name is
  // not an identity.
  function group(cases, C) {
    var map = {}, list = [];
    cases.forEach(function (c) {
      var p = normPhone(c.phone, C);
      c.phoneNorm = p;
      var key = p ? 'p:' + p : 'c:' + refKey(c.kind, c.id);
      var g = map[key];
      if (!g) { g = map[key] = { key: key, phone: p, name: c.customer || 'Customer', cases: [] }; list.push(g); }
      g.cases.push(c);
      if (!g.name || g.name === 'Customer') g.name = c.customer || g.name;
    });
    list.forEach(function (g) {
      g.cases.sort(function (a, b) { return (b.due ? 1 : 0) - (a.due ? 1 : 0) || b.score - a.score || (b.open ? 1 : 0) - (a.open ? 1 : 0) || (b.since || 0) - (a.since || 0); });
      g.openCases = g.cases.filter(function (c) { return c.open; });
      g.due = g.cases.some(function (c) { return c.due; });
      g.score = g.cases.reduce(function (m, c) { return Math.max(m, c.score); }, 0);
      g.reason = g.due ? g.cases[0].reasons[0] : null;
      g.dueCount = g.cases.filter(function (c) { return c.due; }).length;
      g.waiting = g.openCases.some(function (c) { return c.ball === 'customer' && !c.finished; });
      g.ready = g.openCases.some(function (c) { return c.ready; });
      g.late = g.openCases.some(function (c) { return c.late; });
      var lt = null;
      g.cases.forEach(function (c) { if (c.lastTold && (!lt || (ms(c.lastTold.at) || 0) > (ms(lt.at) || 0))) lt = c.lastTold; });
      g.lastTold = lt;
      g.cases.forEach(function (c) { c.hay = [c.code, c.what, c.who, c.search, c.unitCodes.join(' '), c.linkedCode].join(' ').toLowerCase(); });
      g.hay = [g.name, g.phone, g.phone ? g.phone.slice(-10) : ''].concat(g.cases.map(function (c) {
        return [c.customer, c.via, c.hay].join(' ');
      })).join(' ').toLowerCase();
    });
    list.sort(function (a, b) { return b.score - a.score || (b.openCases.length ? 1 : 0) - (a.openCases.length ? 1 : 0) || a.name.localeCompare(b.name); });
    return list;
  }
  function count(cases) {
    var n = { due: 0, open: 0, ready: 0, readyNew: 0, late: 0, waiting: 0, noPromise: 0, build: 0, service: 0, rma: 0 };
    cases.forEach(function (c) {
      if (c.due) n.due++;
      if (!c.open) return;
      n.open++;
      n[c.kind]++;
      if (c.ready) n.ready++;
      if (c.reasons.some(function (r) { return r.key === 'ready'; })) n.readyNew++;
      if (c.late) n.late++;
      if (c.answer) n.waiting++;
      if (c.noPromise) n.noPromise++;
    });
    return n;
  }

  // The call list's headings, in the order they are worked.
  var BUCKETS = [
    ['first', 'Do these first'], ['answer', 'Get an answer'], ['news', 'Share what’s new'], ['checkin', 'Check in'], ['later', 'Tried, try again later']
  ];
  var BUCKET_OF = { follow_up: 'first', ready: 'first', late: 'first', answer: 'answer', answered: 'news', moved: 'news', never: 'news', reached: 'news', ready_wait: 'checkin', quiet: 'checkin' };
  function bucketOf(c) {
    if (!c || !c.due) return '';
    return c.noAnswerAt != null ? 'later' : BUCKET_OF[c.reasons[0].key] || 'checkin';
  }
  // The words a customer would use.
  function kindWord(c) {
    if (c.kind === 'build') return 'New PC';
    if (c.kind === 'rma') return 'Warranty';
    var t = c.row && c.row.service_type;
    return t === 'on_site' ? 'Visit' : t === 'remote' ? 'Remote help' : 'Repair';
  }
  function shortWhat(c) {
    if (c.kind === 'build') { var sp = (c.row && c.row.specs) || {}; return [sp.cpu, sp.gpu].filter(Boolean).join(', ') || 'Build ' + c.code; }
    if (c.kind === 'rma') return spoken([trim(c.row.brand), trim(c.row.model)].filter(Boolean).join(' ')) || 'Part';
    return spoken(c.row.device_label) || 'Device';
  }

  // view: 'due' | 'open' | 'ready' | 'answer' | 'late' | 'nodate'; kind: '' | 'build' | …
  function filter(customers, view, kind, query) {
    var q = trim(query).toLowerCase();
    var digits = q.replace(/\D/g, '');
    var words = q.split(/\s+/).filter(Boolean);
    return customers.filter(function (g) {
      if (q) {
        // A search looks everywhere, closed tickets included, whatever the tab.
        // Digits match a number typed with spaces or +91 in front of it.
        if (digits.length >= 4 && /^[\d\s+()-]+$/.test(q)) {
          var d = digits.length > 10 ? digits.slice(-10) : digits;
          if (g.phone && g.phone.indexOf(d) !== -1) return true;
        }
        return words.every(function (w) { return g.hay.indexOf(w) !== -1; });
      }
      var cs = kind ? g.cases.filter(function (c) { return c.kind === kind; }) : g.cases;
      if (!cs.length) return false;
      switch (view) {
        case 'due': return cs.some(function (c) { return c.due; });
        case 'ready': return cs.some(function (c) { return c.open && c.ready; });
        case 'answer': return cs.some(function (c) { return c.open && c.answer; });
        case 'late': return cs.some(function (c) { return c.open && c.late; });
        case 'nodate': return cs.some(function (c) { return c.noPromise; });
        default: return cs.some(function (c) { return c.open; });
      }
    });
  }

  // ── the story of one case ─────────────────────────────────────────────────
  // One newest-first list: what moved, what was found, notes, and what the
  // customer was told. The assigning machinery is not part of the story.
  var NOISE = { offer: true, suggest: true, claim: true, edit: true, media: true, assign: true };
  function feed(c, events, M, now) {
    var out = [];
    (events || []).forEach(function (e) {
      if (!e || NOISE[e.kind]) return;
      var at = ms(e.at);
      if (at == null) return;
      var label = e.to_stage ? (c.kind === 'rma' ? M.rmaStaffLabel(e.to_stage) : M.staffLabel(e.to_stage)) : '';
      var text = trim(e.body);
      // "Received at counter. Fault: …" under the title "Received at counter" says it twice.
      if (label && text.toLowerCase().indexOf(label.toLowerCase()) === 0) text = trim(text.slice(label.length).replace(/^[\s.:,-]+/, ''));
      out.push({ at: at, type: e.kind === 'note' ? 'note' : 'step', title: e.kind === 'note' ? 'Note' : (label || (e.kind === 'qc' ? 'QC' : e.kind === 'quote' ? 'Quote' : '')),
                 text: text && text !== label ? text : '', who: trim(e.actor_name), seen: !!e.customer_visible });
    });
    if (c.kind === 'build') {
      var log = c.row.diagnostics && Array.isArray(c.row.diagnostics.eventLog) ? c.row.diagnostics.eventLog : [];
      log.forEach(function (e) {
        var at = e && ms(e.timestamp);
        if (at == null) return;
        var same = /^Deadline changed: (.+?) → (.+?)(?: UTC)?$/.exec(trim(e.event));
        if (same && same[1] === same[2]) return;       // the same date written two ways
        out.push({ at: at, type: 'step', title: '', text: trim(e.event), who: trim(e.user), seen: false });
      });
      if (c.cameIn) out.push({ at: c.cameIn, type: 'step', title: 'Booked', text: '', who: '', seen: false });
    }
    (c.contacts || []).forEach(function (x) {
      var at = ms(x.at);
      if (at == null) return;
      out.push({ at: at, type: 'contact', title: (OUTCOMES[x.outcome] || 'Contact') + ' · ' + (CHANNELS[x.channel] || x.channel || ''),
                 text: trim(x.body), who: trim(x.by_name), seen: false, next: ms(x.next_update_at) });
    });
    out.sort(function (a, b) { return b.at - a.at; });
    return out;
  }
  // When each service step was first reached, by whom, and how long it took.
  function stepTimes(c, events, now) {
    if (c.kind !== 'service') return withTook(c, c.steps.map(function (s) { return { at: s.at || null, by: s.by || '', took: null }; }), now);
    var evs = (events || []).filter(function (e) { return e && e.to_stage && ms(e.at) != null; })
      .sort(function (a, b) { return ms(a.at) - ms(b.at); });
    var times = c.steps.map(function (s, i) {
      var e = null;
      for (var k = 0; k < evs.length; k++) { if (s.stages.indexOf(evs[k].to_stage) !== -1) { e = evs[k]; break; } }
      if (!e && i === 0) return { at: c.cameIn, by: '', took: null };
      return e && s.state !== 'todo' ? { at: ms(e.at), by: trim(e.actor_name), took: null } : { at: null, by: '', took: null };
    });
    return withTook(c, times, now);
  }
  function withTook(c, times, now) {
    for (var i = 0; i < times.length; i++) {
      if (times[i].at == null) continue;
      var nxt = null;
      for (var j = i + 1; j < times.length; j++) { if (times[j].at != null) { nxt = times[j].at; break; } }
      if (c.steps[i].state === 'now') times[i].took = now - times[i].at;
      else if (nxt != null && nxt >= times[i].at) times[i].took = nxt - times[i].at;
    }
    return times;
  }
  // What happened after the customer was last told something.
  function sinceTold(list, c) {
    var t = c.lastTold ? ms(c.lastTold.at) : null;
    return list.filter(function (x) { return x.type === 'step' && (t == null || x.at > t); });
  }

  // ── what to tell them ─────────────────────────────────────────────────────
  // The date line, said honestly: a passed date is called passed.
  function whenLine(c, now) {
    if (!c.open || c.ready) return '';
    if (c.visit != null && c.visit > now) return 'Booked for ' + fmtWhen(c.visit, now) + '.';
    if (c.promised == null) return '';
    if (c.promised < now) return c.promiseKind === 'collect'
      ? 'We were to collect it from the centre by ' + fmtDate(c.promised, now) + '. Ask ' + (c.who || 'the RMA desk') + ' when it will be collected before you call.'
      : c.promiseKind === 'expected'
      ? 'It was expected back by ' + fmtDate(c.promised, now) + ' and is not back yet. Get a new date before you call.'
      : 'We had promised ' + fmtDate(c.promised, now) + ' and missed it. Get a new date before you call.';
    if (c.promiseKind === 'collect') return 'We collect it by ' + fmtDate(c.promised, now) + '.';
    return c.promiseKind === 'expected' ? 'Expected back by ' + fmtDate(c.promised, now) + '.' : 'We promised it for ' + fmtDate(c.promised, now) + '.';
  }
  function customerWhen(c, now) {
    if (!c.open || c.ready) return '';
    // RMA sentences already carry their date.
    if (c.kind === 'rma' || c.visit != null || c.promised == null || c.promised < now) return '';
    return 'It is planned for ' + fmtDate(c.promised, now) + '.';
  }
  var BUSINESS = /(^|[^a-z])(co|company|corp|ltd|limited|pvt|llp|inc|computers|systems|technologies|solutions|services|traders|enterprises|agencies|associates|clinic|hospital|cafe|café|restaurant|hotel|school|college|office|store|stores|studio|labs?)(?=$|[^a-z])/i;
  function hello(name) {
    var n = trim(name).replace(/^(dr|mr|mrs|ms|miss)\.?\s+/i, '');
    if (!n || n === 'Customer') return 'Hello,';
    return 'Hi ' + (BUSINESS.test(n) ? n.split(',')[0] : first(n)) + ',';
  }
  function trackTail(c, C) {
    var out = [];
    if (c.code) out.push('Code: ' + c.code);
    if (c.code && C && C.trackLink && (!C.canTrackByLink || C.canTrackByLink(c.code))) {
      out.push('Track it here: ' + C.trackLink(c.code));
      out.push('Use the last 4 digits of this phone number to open it.');
    }
    out.push('— Neo Tokyo');
    return out;
  }
  // The WhatsApp text for a case. The shared templates where one fits the
  // step exactly; otherwise an update in the same words as `say`.
  function message(c, C, now, quote) {
    var T = C && C.WA_TEMPLATES;
    var r = c.row;
    try {
      if (T && c.kind === 'service') {
        if (c.stageKey === 'ready') return c.lastTold && c.lastTold.stage_key === 'ready' ? T.reminder_collect(r) : T.ready(r);
        if (c.stageKey === 'quoted' && quote) return T.quote_lines(r, quote);
        if ((c.stageKey === 'logged' || c.stageKey === 'received') && !c.lastTold) return T.created(r);
        if (c.stageKey === 'scheduled' || c.stageKey === 'session_booked') return T.visit_booked(r);
      }
      if (T && c.kind === 'rma') {
        var u = Object.assign({}, r, { owner_name: c.customer, sender_name: c.customer });
        if (r.stage === 'returning' || (r.stage === 'ready_to_return' && r.return_confirmed !== false)) return T.rma_ready(u);
        if (c.atStart === false && r.stage === 'received' && !c.lastTold && !r.check_result) return T.rma_received(u);
      }
    } catch (e) { /* the plain update below */ }
    var what = c.kind === 'build' ? 'An update on your new PC. ' : '';
    var when = customerWhen(c, now);
    return [hello(c.customer), what + c.say + (when ? ' ' + when : '')].concat(trackTail(c, C)).join('\n');
  }

  var api = {
    RULE: RULE, CHANNELS: CHANNELS, OUTCOMES: OUTCOMES, BUILD_STEPS: BUILD_STEPS,
    BUCKETS: BUCKETS, bucketOf: bucketOf, kindWord: kindWord, shortWhat: shortWhat,
    build: build, filter: filter, applyContacts: applyContacts, indexContacts: indexContacts, refKey: refKey,
    feed: feed, stepTimes: stepTimes, sinceTold: sinceTold, isTold: isTold, whenLine: whenLine, message: message,
    dayEnd: dayEnd, daysOver: daysOver, spoken: spoken, fmtDate: fmtDate, fmtTime: fmtTime, fmtWhen: fmtWhen, fmtAgo: fmtAgo, ms: ms
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') global.NeoCareModel = api;
})(typeof window !== 'undefined' ? window : this);
