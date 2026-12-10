/* Help guides: QC — builds (index.html #staff-screen and #ticket-modal, app.js, build-summary.js, build-journal.js, qc-service.js). */
(function () {
  'use strict';
  if (!window.NeoHelp) return;

  // A sign, written short: look kind, tone, text on the sample, name, meaning, selector.
  function S(kind, tone, text, name, means, match) {
    var s = { look: { kind: kind, tone: tone }, name: name, means: means };
    if (text) s.look.text = text;
    if (match) s.match = match;
    return s;
  }

  NeoHelp.addMany([
    {
      id: 'qc.list',
      module: 'qc',
      title: 'The QC board: New builds',
      summary: 'Every PC build that is not finished, as cards. Four tiles on top give the numbers, the search and filters narrow the list, and a click on a card opens its summary.',
      who: 'Anyone with a QC role (desk, tech or lead). Leads (rank 3 and up) have every QC role. Technicians who only work from the phone app cannot open this screen.',
      screen: 'staff-screen',
      anchors: [{ sel: '#staff-screen > header.navbar', place: 'append', big: true }],
      region: ['#staff-screen > header.navbar', '#staff-screen .qc-tabrow', '#stats-summary-bar', '#staff-screen .qb-head', '#tickets-grid', '#staff-screen .qb-archive'],
      keywords: 'qc builds board cards tiles active builds search filter technician completed table new ticket history bell',
      steps: [
        { t: 'Open **QC** on the left supertab. You land on the `New builds` tab.' },
        { t: 'Read the four tiles first: `Active builds`, `Under QC`, `At risk` and `Completed`.' },
        { t: 'Find a build. Type in the search box (customer, technician, ticket number or a serial), or use the two filters for status and technician.', tip: 'The filter "No technician yet" shows every build that nobody has been given.' },
        { t: 'Read the card: customer, code, stage, the CPU and GPU line, any warning notes, the three bars, then the technician and the due date at the foot.' },
        { t: 'Click the card to open its summary page. Press **Edit** there when you need to change something.' },
        { t: 'A build with no technician shows **Assign…** on its card. Click it to give the build to someone.' },
        { t: 'Finished builds move to the table at the bottom, `Completed builds`. Click a row to open its summary, or use **Print**, **PDF** or **Edit** on it. Click the heading to fold the table away.' },
        { t: 'Use **+ New Ticket** (top right) to start a new build.' }
      ],
      signs: [
        S('chip', 'brand', 'Active builds', 'Tile: Active builds', 'Builds on the floor now (every build that is not finished).', '#stats-summary-bar .qb-kpi.k-active'),
        S('chip', 'info', 'Under QC', 'Tile: Under QC', 'Builds waiting for QC or being tested.', '#stats-summary-bar .qb-kpi.k-qc'),
        S('chip', 'warning', 'At risk', 'Tile: At risk', 'Builds due in the next 24 hours, or already late.', '#stats-summary-bar .qb-kpi.k-risk'),
        S('chip', 'success', 'Completed', 'Tile: Completed', 'Builds that passed QC and are finished.', '#stats-summary-bar .qb-kpi.k-done'),
        S('chip', 'brand', '12', 'Number beside "Active builds"', 'How many active builds there are in total. It does not change when you filter.', '#active-count'),
        S('chip', 'success', '5', 'Green number on "Completed builds"', 'How many finished builds there are.', '#completed-count'),
        S('dot', '#F59E0B', '', 'Amber stripe on a card', 'The build is **Awaiting Components**: parts have not all arrived.', '#tickets-grid .qb-card.s-awaiting'),
        S('dot', '#3B82F6', '', 'Blue stripe on a card', 'The build is **Build Commenced**: it is being put together.', '#tickets-grid .qb-card.s-building'),
        S('dot', '#8B5CF6', '', 'Purple stripe on a card', 'The build is **Awaiting QC**: assembly is done and it waits for testing.', '#tickets-grid .qb-card.s-waiting_qc'),
        S('dot', 'brand', '', 'Pink stripe on a card', 'The build is in QC and stress testing.', '#tickets-grid .qb-card.s-qc_testing'),
        S('chip', 'warning', 'Awaiting Components', 'Stage pill: amber', 'Waiting for parts to be delivered.', '#tickets-grid .qb-stage.s-awaiting'),
        S('chip', 'info', 'Build Commenced', 'Stage pill: blue', 'Assembly is under way.', '#tickets-grid .qb-stage.s-building'),
        S('chip', 'violet', 'Awaiting QC', 'Stage pill: purple', 'All five assembly checks are ticked; QC has not started.', '#tickets-grid .qb-stage.s-waiting_qc'),
        S('chip', 'brand', 'QC Stress Testing', 'Stage pill: pink', 'QC checks and stress testing are going on.', '#tickets-grid .qb-stage.s-qc_testing'),
        S('dot', 'danger', '', 'Red tint and red border on a card', 'The deadline has passed.', '#tickets-grid .qb-card.risk-overdue'),
        S('chip', 'danger', 'DOA / damaged parts (1)', 'Red note on a card', 'A part arrived dead or damaged and was written in the Component Condition Report.', '#tickets-grid .qb-note.bad'),
        S('chip', 'warning', 'Awaiting: GPU', 'Amber note on a card', 'These parts are still to come. It follows the "Awaiting Components?" box in the form.', '#tickets-grid .qb-note.warn'),
        S('chip', 'info', '2 questions waiting for a reply   Reply ›', 'Blue note on a card', 'Sales asked questions about this build. Click it to open the form and answer.', '#tickets-grid .qb-note.query'),
        S('chip', 'brand', 'Customer asks', 'Customer chips on a card', 'A question from the customer, an update you promised, or when they were last told. The red ones are due.', '#tickets-grid .cb .cb-chip, #tickets-grid .cb .cb-told'),
        S('bar', 'brand', '60%', 'Assembly bar', 'How many of the 5 assembly checks are ticked.', '#tickets-grid .qb-bar:nth-child(1)'),
        S('bar', 'brand', '45%', 'QC bar', 'How many of the 11 QC checks are ticked.', '#tickets-grid .qb-bar:nth-child(2)'),
        S('bar', 'brand', '90%', 'Stress bar', 'Time under load, against 30 minutes for a full bar (older builds count their runs). The same number as the bar in the build form. It stops short of 100% until the tester signs off on the Bench.', '#tickets-grid .qb-bar:nth-child(3)'),
        S('bar', 'success', '100%', 'Green bar', 'That part is complete.', '#tickets-grid .qb-bar.is-done'),
        S('dot', 'success', 'Assigned to Rahul · 2 h ago', 'Technician chip with a green dot', 'Someone has this build.', '#tickets-grid .qb-tech.q-tone-ok'),
        S('dot', 'warning', 'No technician yet', 'Technician chip with an amber dot', 'Nobody has this build. The QC desk gives it to someone.', '#tickets-grid .qb-tech.q-tone-warn'),
        S('dot', 'muted', '(old assignment)', 'Technician chip with a grey dot', 'An old assignment from before the new system, or a finished build with no technician recorded.', '#tickets-grid .qb-tech.q-tone-muted'),
        S('btn', 'ink', 'Assign…', 'Assign… button', 'Gives this build to a technician.', '#tickets-grid .qb-assign'),
        S('chip', 'ink', '3 days left', 'Due date pill', 'The deadline, with the days left in bold.', '#tickets-grid .qb-due'),
        S('chip', 'warning', 'Due today', 'Amber due date', 'Less than 24 hours left. The words say whether that is today or tomorrow (`1 day left`).', '#tickets-grid .qb-due.risk-soon'),
        S('chip', 'danger', 'Overdue 2d', 'Red due date', 'The deadline has passed. `Overdue` alone means it passed less than a day ago.', '#tickets-grid .qb-due.risk-overdue'),
        S('chip', 'muted', 'No deadline', 'Grey "No deadline"', 'This build has no deadline set.', '#tickets-grid .qb-due.none'),
        S('icon', 'ink', '⌕', 'Search box', 'Searches customer, technician, ticket number and serials.', '#search-input'),
        S('icon', 'ink', '▾', 'Fold arrow on "Completed builds"', 'Click to open or close the table. The page remembers your choice.', '#staff-screen .archive-chevron'),
        S('btn', 'ink', '🖨️ Print', 'Print on a finished build', 'Prints the QC report for that build.', '#archive-table-body .print-row-btn'),
        S('btn', 'ink', '💾 PDF', 'PDF on a finished build', 'Saves the QC report as a PDF file.', '#archive-table-body .pdf-row-btn'),
        S('btn', 'ink', '✏️ Edit', 'Edit on a finished build', 'Opens the build form.', '#archive-table-body .edit-row-btn'),
        S('icon', 'ink', '🔔', 'Bell', 'Open flags raised on builds. Click it to read them.', '#btn-notif-bell'),
        S('chip', 'danger', '3', 'Red number on the bell', 'How many flags are open. It shows 9+ above nine.', '#notif-badge'),
        S('dot', '#38BDF8', '', 'Blue edge on a flag', 'Info: worth noting.', '#notif-list .notif-item.sev-info'),
        S('dot', '#F59E0B', '', 'Amber edge on a flag', 'Needs attention.', '#notif-list .notif-item.sev-warn'),
        S('dot', 'danger', '', 'Red edge on a flag', 'Critical: the build is blocked.', '#notif-list .notif-item.sev-critical'),
        S('icon', 'ink', '🌓', 'Moon and sun', 'Switches between the light and dark look.', '#btn-toggle-theme'),
        S('btn', 'ink', '🔧 Service', 'Service button', 'Goes to the Service screen.', '#btn-open-service'),
        S('chip', 'brand', '2', 'Number on the "After service" tab', 'How many service tests are waiting or running. Empty when there are none.', '#qc-service-n'),
        S('dot', 'danger', '', 'Dot on the QC icon (left supertab)', 'A customer has asked a question on a build and it has not been answered.', '#app-rail .rail-item[data-section="builds"]')
      ],
      tips: [
        'Rest the pointer on a card for a moment and a small preview opens next to it, with the bars, the parts and the technician. It closes when you move away.',
        'The board sorts by deadline, soonest first, unless Settings says otherwise.',
        'The board updates by itself when someone else changes a build. There is no refresh button.'
      ],
      problems: [
        { q: '"No active builds matching filters."', a: 'Clear the search box and set both filters back to "All".' },
        { q: 'I cannot see QC on the left supertab', a: 'You need a QC role. Ask a lead to set it in Settings, People & access.' },
        { q: '"Assigning is not available on this PC — restart Neo Service."', a: 'Close Neo Service and open it again. If it still happens, tell the developer.' }
      ],
      related: ['qc.new', 'qc.stages', 'qc.summary', 'qc.assign', 'qc.flags', 'qc.after', 'bench.board']
    },

    {
      id: 'qc.new',
      module: 'qc',
      title: 'Creating and editing a build ticket',
      summary: 'One form holds the whole build: the customer, the deadline, who builds it, every part, and later the checks. Save it once, and the rest of the form opens up.',
      who: 'Anyone with a QC role can create and edit a build. Only a QC lead can change a deadline once the build is saved.',
      before: [
        'The customer\'s name and **mobile number**. The customer follows their build online with the last 4 digits of that number.',
        'The invoice as a PDF, if you have it. It fills every part for you.',
        'Which sales executive closed the sale.'
      ],
      anchors: [{ sel: '#ticket-modal #modal-title', place: 'append' }],
      region: ['#ticket-modal .ticket-modal-header', '#ticket-form', '#ticket-modal .modal-footer'],
      keywords: 'new ticket create edit form customer mobile deadline sales executive priority specs cooler awaiting components customer supplied damaged doa verification serial save',
      steps: [
        { t: 'Press **+ New Ticket**. The form opens as `Create Build Ticket`.' },
        { t: 'Under **Basic Details**, type the **Customer Name** and **Customer Mobile** (10 digits, or + and the country code).', tip: 'A new build cannot be saved without a name and a valid mobile number. The other starred fields are not forced, so you can fill parts in later.' },
        { t: 'Check the **Deadline**. New builds start at tomorrow, 6:00 pm, in this PC\'s time.' },
        { t: 'Pick the **Sales Executive (closed the deal)**. The build is theirs: flags and updates go to them.' },
        { t: 'Leave **Build Priority** on its own or choose one: `Light`, `Medium`, `Important`, `High Value`, `Exceptional`. It follows the invoice total (under ₹1,50,000 Light, up to ₹2,00,000 Medium, above that Important). `High Value` and `Exceptional` are only set by hand.' },
        { t: 'Under **Target Build Specifications**, fill the parts: read the invoice (see the invoice guide) or type each one and pick from the list. For the cooler, choose `Stock Cooler`, `Air Cooler` or `AIO Liquid Cooler` first.' },
        { t: 'Tap how many **Sticks** of RAM and how big **Each** is. The line under them adds it up and warns if the RAM name disagrees.' },
        { t: 'If the customer brought a part, tick it under **Customer-Supplied Parts**. It is left out of the cost and never counts as a mismatch.' },
        { t: 'If a part has not been delivered, tick **Awaiting Components?**, choose the part, add a model if you know it, and press **+ Add**. That part\'s box is greyed until you remove the chip.' },
        { t: 'Choose the **Assigned Technician** if you know who builds it. They are given the build right after you save.' },
        { t: 'Press **Save Ticket**. You will see "✓ Ticket created."' },
        { t: 'Open the build again later for the rest: serial scans, damage report, assembly, QC checks, timeline and notes.', tip: 'Press **Cancel** or × to leave. If you changed anything, you are asked before it is thrown away.' }
      ],
      signs: [
        S('chip', 'brand', 'Create Build Ticket', 'Form title', 'Says whether you are making a new build or editing one.', '#modal-title'),
        S('chip', 'info', 'Medium', 'Priority chip in the header', 'The Build Priority. Light is grey-blue, Medium sky blue, Important amber, High Value pink, Exceptional is the strongest.', '#tmh-priority'),
        S('chip', 'muted', '👤 Name', 'Owner chip', 'The sales executive who closed the sale.', '#tmh-owner'),
        S('chip', 'muted', '📅 3 days left', 'Deadline chip', 'Time left. It turns amber under 24 hours and red when late. A finished build says "✓ Finished" with the date.', '#tmh-deadline'),
        S('dot', 'success', 'Parts', 'Green dot in the journey strip', 'That stage is behind the build.', '#tmh-journey .tmj-step.done'),
        S('dot', 'brand', 'Assembly', 'Pink ring in the journey strip', 'The stage the build is at now.', '#tmh-journey .tmj-step.current'),
        S('dot', 'muted', 'QC', 'Pale dot in the journey strip', 'A stage not reached yet (or a ticket not saved yet). Click any step to jump to that part of the form.', '#tmh-journey .tmj-step.idle'),
        S('chip', 'warning', '⚠ This ticket was updated by another device.', 'Yellow banner at the top', 'Someone else saved this build while you had it open. **Reload form** shows their version and drops what you typed. If you save anyway, you are asked first, because your form replaces their changes.', '#ticket-conflict-banner'),
        S('chip', 'brand', '⏳ Awaiting', 'Pink "Awaiting" badge on a part', 'That part has not arrived. Its box is greyed out until you remove the chip.', '.awaiting-badge'),
        S('chip', 'brand', 'CPU — Ryzen 5', 'Pink chip with ×', 'A part still awaited. Press × to say it arrived.', '#awaiting-chips-list'),
        S('chip', 'success', '✓ In the parts list', 'Green chip under a part', 'The name is in the shared parts list. It shows the price; **Details** shows where it came from.', '.spec-info.is-in:not(.is-invoice):not(.is-web) .si-chip'),
        S('chip', 'success', 'From the invoice', 'Green "From the invoice"', 'The invoice filled this part. It stays so until you type something else.', '.spec-info.is-invoice .si-chip'),
        S('chip', 'info', 'Added from the shops', 'Blue chip under a part', 'You picked it from an online shop search. It was added to the parts list for the office to check.', '.spec-info.is-web .si-chip'),
        S('chip', 'warning', 'Typed by hand', 'Amber chip under a part', 'You used the typed name. It was added for the office to check.', '.spec-info.is-manual .si-chip'),
        S('chip', 'muted', 'Not in the parts list', 'Grey chip under a part', 'The name is not in the list. **Search the shops** looks for it online.', '.spec-info.is-none .si-chip'),
        S('btn', 'ink', '16 GB', 'Lit RAM button', 'The lit button is the value in the box next to it. Anything the buttons do not offer goes in the box.', '#ram-pick .rp-opts button.on'),
        S('text', 'success', '2 × 16 GB = 32 GB in all', 'Green RAM line', 'Sticks and size agree with the RAM name.', '#ram-pick-sum.is-ok'),
        S('text', 'warning', 'Check the sticks.', 'Amber RAM line', 'The RAM name describes a different kit from the sticks you picked.', '#ram-pick-sum.is-warn'),
        S('text', 'muted', 'Pick how many sticks…', 'Grey RAM line', 'Sticks or size are still empty.', '#ram-pick-sum.is-todo'),
        S('text', 'ink', 'NVMe PCIe 4.0 · QC minimum …', 'Line under the SSD', 'What kind of drive it is and the speed QC will hold it to. An amber "Drive type not known" uses the Settings minimums.', '#ssd-spec-line'),
        S('text', 'danger', '⛔ CPU socket AM5 does not match…', 'Red compatibility row', 'The CPU and motherboard (or RAM and board) do not fit. Check the names. It never stops you saving.', '#config-synergy-warnings .synergy-item.synergy-error'),
        S('text', 'warning', '⚠️ The LGA… platform typically uses DDR…', 'Amber compatibility row', 'A likely mismatch between the CPU and RAM. Worth a look.', '#config-synergy-warnings .synergy-item.synergy-warn'),
        S('chip', 'brand', '♻ REUSED PARTS', 'Reused parts badge', 'At least one part is the customer\'s own.', '#cust-supplied-badge'),
        S('chip', 'muted', '3 / 8 verified', 'Verified count', 'How many parts have a scan that matches (or has no invoice serial to compare with).', '#cv-summary-badge'),
        S('dot', 'success', 'Matches invoice', 'Green dot / green row / ✓', 'The scanned serial matches the invoice.', '#component-verify-section .cv-legend .cv-dot.ok, #cv-rows .cv-row.ok'),
        S('dot', 'warning', 'No invoice serial', 'Amber dot / amber row / !', 'There was no serial on the invoice to compare with. Your scan is recorded.', '#component-verify-section .cv-legend .cv-dot.warn, #cv-rows .cv-row.warn'),
        S('dot', 'danger', 'Mismatch', 'Red dot / red row / ✕', 'The part that arrived is not the one on the invoice. Flag it before building.', '#component-verify-section .cv-legend .cv-dot.bad, #cv-rows .cv-row.bad'),
        S('dot', 'muted', 'Not scanned yet', 'Grey dot / ·', 'No serial typed or scanned yet.', '#component-verify-section .cv-legend .cv-dot.idle, #cv-rows .cv-row.idle'),
        S('chip', 'warning', 'Amber row with a serial', 'Amber row: serial on another ticket', 'This serial is already recorded on a different build. Check you have not entered a part twice.', '#cv-rows .cv-row.dup-serial'),
        S('chip', 'warning', '⏳ Awaiting', 'Chip on a verification row', 'That part is marked as awaited.', '#cv-rows .cv-chip.await'),
        S('chip', 'info', '♻ Customer part', 'Chip on a verification row', 'That part is the customer\'s own.', '#cv-rows .cv-chip.cust'),
        S('text', 'success', '✓ All components verified…', 'Green line under the rows', 'Every part has been checked against the invoice. Cleared to build.', '#cv-gate-note.ok'),
        S('text', 'danger', '✕ Serial mismatch on: …', 'Red line under the rows', 'A serial mismatch, a double entry, or a part dead on arrival. Read it and act before building.', '#cv-gate-note.bad'),
        S('chip', 'danger', 'DOA', 'Red DOA tag', 'Dead on arrival.', '#damage-list .damage-tag.tag-doa'),
        S('chip', 'warning', 'DAMAGED', 'Amber DAMAGED tag', 'Physically damaged.', '#damage-list .damage-tag.tag-damaged'),
        S('chip', 'danger', '⚠ DOA / DAMAGED COMPONENTS', 'Damage badge', 'At least one part is written up as dead or damaged.', '#damage-status-badge'),
        S('btn', 'ink', '⚑ Flag', 'Flag button', 'Tells the sales executive about a problem in this section. See the flags guide.', '#ticket-form .flag-btn'),
        S('chip', 'info', '2 awaiting reply', 'Count on Sales Queries', 'Sales questions waiting for your answer (amber), or "all answered" (green).', '#modal-queries-count'),
        S('btn', 'ink', '🖨️ Print QC Report', 'Print QC Report', 'Prints the QC report for this build.', '#btn-print-report'),
        S('btn', 'ink', '💾 Save as PDF', 'Save as PDF', 'Saves the report as `QC_Report_<customer>_<code>.pdf`.', '#btn-save-pdf'),
        S('btn', 'ink', '🔗 Tracking link', 'Tracking link', 'Copies the link the customer uses to follow their build.', '#btn-track-copy'),
        S('btn', 'ink', '💬 WhatsApp', 'WhatsApp', 'Opens WhatsApp with a ready message and the link. It needs the customer\'s mobile on the build.', '#btn-track-wa'),
        S('btn', 'ink', '👁️ Customer view', 'Customer view', 'Opens the customer\'s own page for this build.', '#btn-customer-view')
      ],
      tips: [
        'Only a real click on **Save Ticket** saves. Pressing Enter in a box, or a scanner\'s Enter, never saves by accident.',
        'The tracking link, WhatsApp and Customer view buttons stay hidden until the customer website is live.',
        'If you are offline, the build is kept on this PC and you see an amber note. Open it and save again when the internet is back.'
      ],
      problems: [
        { q: '"Please enter a customer name to create the ticket."', a: 'Type the customer\'s name in **Customer Name**.' },
        { q: '"Enter the customer\'s mobile number…" or "That mobile number doesn\'t look right…"', a: 'Use 10 digits, or + and the country code.' },
        { q: '"✓ Ticket created on this PC. It reaches the cloud once the connection is back."', a: 'The build is safe on this PC. Check the internet, then open the build and press **Save Ticket** again. A technician you picked is only given the build once it has reached the cloud.' },
        { q: '"Could not save the ticket: …"', a: 'Read the reason. Try again. If it keeps failing, tell the developer.' },
        { q: '"You have unsaved changes on this ticket."', a: 'Press **Discard** to leave without saving, or stay and press **Save Ticket**.' },
        { q: '"<CAT> is already listed as awaiting."', a: 'Only one chip per part. Remove the old chip first, then add it again.' }
      ],
      related: ['qc.invoice', 'qc.assign', 'qc.timer', 'qc.flags', 'qc.journal', 'qc.finish', 'qc.stages']
    },

    {
      id: 'qc.invoice',
      module: 'qc',
      title: 'Filling the parts from the invoice',
      summary: 'Drop the customer\'s invoice PDF and every part is read, matched to the parts list, priced and typed into the form for you. You check the result, then save.',
      who: 'Anyone who can edit a build.',
      before: ['The invoice as a PDF file on this PC. A scanned PDF works too, but takes longer.'],
      anchors: [{ sel: '#invoice-drop .iv-drop-text > b', place: 'append', small: true }],
      region: ['#invoice-drop', '#invoice-import-status'],
      keywords: 'invoice pdf ocr scan import fill parts price subtotal check serial drop',
      steps: [
        { t: 'Open the build form and find **Target Build Specifications**.' },
        { t: 'Drag the PDF onto the box that says `Fill every part from the invoice`, or press **📎 Choose invoice** and pick the file.', tip: 'Only PDF files work. Anything else says "Drop the invoice as a PDF file."' },
        { t: 'Wait while the three steps light up: `Read the invoice`, `Match each part`, `Fill the fields`. A PDF with no text inside is read from its page picture, which takes 10 to 30 seconds.' },
        { t: 'Read the result card. It says how many parts were filled and the parts subtotal. Each part is a row: the part, the name, the price, and a badge.' },
        { t: 'Look at every row marked `Check`. The invoice words these unusually, so make sure each one landed in the right field. Click a row to jump to its field.' },
        { t: 'Read the notes below the rows: parts the invoice did not have, parts waiting for delivery, and invoice lines that were not added as a part. Type any missing part yourself.' },
        { t: 'Check the RAM sticks, the SSD line and the compatibility box. Then press **Save Ticket**.' },
        { t: 'Wrong invoice? Press **Choose another invoice**. Press **Hide this summary** to tidy the card away.' }
      ],
      signs: [
        S('btn', 'brand', '📎 Choose invoice', 'Choose invoice', 'Opens a file picker for the PDF.', '#btn-import-invoice'),
        S('icon', 'ink', '📄', 'Drop box', 'Drop the PDF here. The box turns solid pink when a file is over it.', '#invoice-drop'),
        S('chip', 'brand', '2 Match each part', 'Blue step pill', 'This step is being worked on.', '#invoice-import-status .iv-step.is-now'),
        S('chip', 'success', '✓ Read the invoice', 'Green step pill', 'This step is done.', '#invoice-import-status .iv-step.is-done'),
        S('chip', 'success', '✓', 'Green ✓ on a part', 'A sure match. The name and price are filled in.', '#invoice-import-status .iv-row:not(.is-check) .iv-flag'),
        S('chip', 'warning', 'Check', 'Amber "Check" on a part', 'The match is less certain. Make sure it is in the right field and spelt right.', '#invoice-import-status .iv-row.is-check .iv-flag'),
        S('text', 'ink', '₹1,25,000', 'Parts subtotal', 'The invoice prices of the filled parts added up.', '#invoice-import-status .iv-total'),
        S('chip', 'success', '', 'Green-edged result card', 'Every part matched surely.', '#invoice-import-status.is-ok'),
        S('chip', 'warning', '', 'Amber-edged result card', 'At least one part needs a look, or the invoice had nothing recognisable.', '#invoice-import-status.is-warn'),
        S('chip', 'danger', '', 'Red result card', 'The invoice could not be read or the import failed.', '#invoice-import-status.is-error'),
        S('text', 'warning', 'Not found on the invoice: SSD', 'Amber note', 'These parts were not on the invoice. Type them in.', '#invoice-import-status .iv-note.is-warn'),
        S('chip', 'muted', '2 invoice lines not added as a build part', 'Folded list', 'Lines such as monitors, keyboards or labour. If a real PC part is listed here, type it into its field.', '#invoice-import-status .iv-unmatched')
      ],
      tips: [
        'The invoice\'s printed serial numbers are kept. They appear in the `Invoice` column of Component Verification, so scans can be compared.',
        'The prices also update the shared parts list. Odd text that does not look like a product name is never added.',
        'If the invoice fills a part that is marked awaiting, that part is skipped. The note says so.'
      ],
      problems: [
        { q: '"Could not read any text from this invoice, even with OCR."', a: 'The scan is too poor. Try a clearer scan, or type the parts in.' },
        { q: '"No recognizable PC components were found in this invoice."', a: 'Type the parts in by hand. The list in the field will help you.' },
        { q: 'A part landed in the wrong box', a: 'Click its row, fix the name in that field, and type the correct part into the other box.' },
        { q: '"❌ Invoice import failed: …"', a: 'Close the card and try once more. If it repeats, tell the developer.' }
      ],
      related: ['qc.new', 'qc.finish']
    },

    {
      id: 'qc.assign',
      module: 'qc',
      title: 'Giving a build to a technician',
      summary: 'The QC desk gives every build to a technician. There is no queue to claim from. The person you choose has the build at once.',
      who: 'Anyone with a QC role can choose a technician. A technician can hand their build back. A QC lead can take any build back.',
      anchors: [{ sel: '#ticket-modal #form-tech-label', place: 'append', small: true }],
      region: ['#ticket-modal .q-tech-group', '#tickets-grid .qb-card-foot'],
      keywords: 'assign technician pool level senior junior hand back take back release test on this pc history build tier',
      steps: [
        { t: 'From the board: press **Assign…** on the card (only builds with nobody on them show it).' },
        { t: 'Or open the build and choose a name in **Assigned Technician**, then press **Save Ticket**. They are given it right after saving, and you see "✓ Technician assigned."' },
        { t: 'In the dialog, pick the person under **Technician**. Add a **Note** if they should know something. Press **Assign**.', tip: 'Greyed-out names cannot take the build. The reason is written on their line.' },
        { t: 'To move a build to someone else, press **Assign…** again (it says `Move`), pick the new person and give a reason. Both people can read it.' },
        { t: 'A technician who cannot do the build presses **Hand back…**, writes why, and it returns to the desk.' },
        { t: 'A lead can press **Take it back…** on someone else\'s build.' },
        { t: 'Open **Assignment history** under the technician box to see who had it and when.' }
      ],
      signs: [
        S('btn', 'ink', 'Assign…', 'Assign… (card)', 'Opens the dialog to give this build to a technician.', '#tickets-grid .qb-assign'),
        S('text', 'ink', 'Assigned to Rahul · 2 h ago', 'Technician line', 'Who has the build and when they got it. Green when assigned, amber when nobody has it.', '#form-tech-status'),
        S('btn', 'ink', 'Hand back…', 'Hand back… / Take it back…', 'Returns the build to the QC desk, with a reason. A lead sees "Take it back…" on other people\'s builds.', '#btn-tech-release'),
        S('btn', 'ink', '🧪 Test on this PC', 'Test on this PC', 'Opens the test bench for this build. Run it on the build PC itself. Save the form first.', '#btn-tech-test'),
        S('chip', 'muted', 'Rahul — senior', 'Level beside a name', '`junior` or `senior`. Senior builders take the high-value builds.', '#form-tech-pick'),
        S('text', 'ink', 'Assignment history', 'Assignment history', 'A dated list of who was given the build and who handed it back.', '#form-tech-history')
      ],
      tips: [
        'When you choose a name by hand, the build pool and the Junior / Senior level do not stop you. The list only greys out people who have no technician role or are not active staff.',
        'The build\'s priority sets its size. Light is smallest, Exceptional is largest. Seniors are meant for High Value and Exceptional builds.',
        'Only the build\'s own technician and QC staff see **🧪 Test on this PC**.'
      ],
      problems: [
        { q: '"The technician was not set: the build has not reached the cloud yet."', a: 'Open the build again once it has synced and choose them again.' },
        { q: '"…someone else assigned this build first."', a: 'Open the build to see who has it now. Use **Assign…** to move it if needed.' },
        { q: '"You need a Builds role to assign builds."', a: 'Ask a lead to give you a QC role.' },
        { q: 'A name is greyed out', a: 'They have no technician role or are not active staff. Read the reason on that line.' },
        { q: '"Save the build first, then assign a technician."', a: 'Press **Save Ticket**, then choose the technician.' }
      ],
      related: ['qc.new', 'qc.list', 'qc.lead', 'testrun.start', 'bench.board']
    },

    {
      id: 'qc.stages',
      module: 'qc',
      title: 'Where a build is: the stages',
      summary: 'A build moves through five stages. They are worked out from what is ticked in the form, so you never set a stage by hand.',
      who: 'Everyone who reads the board.',
      anchors: [{ sel: '#tmh-journey', place: 'after', small: true }],
      region: ['#tmh-journey', '#filter-status'],
      keywords: 'stage status awaiting building waiting qc testing completed handed over lifecycle step',
      steps: [
        { t: '**Awaiting Components**: not all parts are here. It is set when **Awaiting Components?** is ticked.' },
        { t: '**Build Commenced**: parts are in hand and the build is being put together. Fewer than five assembly checks are ticked.' },
        { t: '**Awaiting QC**: all five assembly checks are ticked and no QC check yet.' },
        { t: '`QC Stress Testing`: QC has started. This holds until stress testing is signed off on the Bench.' },
        { t: '**QC Pass / Completed**: all five assembly checks, all eleven QC checks, and the stress sign-off are done and saved. The build moves to `Completed builds`.' },
        { t: 'After the customer collects the PC, a QC person presses **Mark handed over** on the summary. This is separate from the stage.' }
      ],
      signs: [
        S('chip', 'warning', 'Awaiting Components', 'Stage 1', 'Parts not here yet.', '#staff-screen .qb-stage.s-awaiting, #bs-summary .bs-stage.s-awaiting'),
        S('chip', 'info', 'Build Commenced', 'Stage 2', 'Being assembled.', '#staff-screen .qb-stage.s-building, #bs-summary .bs-stage.s-building'),
        S('chip', 'violet', 'Awaiting QC', 'Stage 3', 'Built, waiting for testing.', '#staff-screen .qb-stage.s-waiting_qc, #bs-summary .bs-stage.s-waiting_qc'),
        S('chip', 'brand', 'QC Stress Testing', 'Stage 4', 'In QC and stress testing.', '#staff-screen .qb-stage.s-qc_testing, #bs-summary .bs-stage.s-qc_testing'),
        S('chip', 'success', 'QC Pass / Completed', 'Stage 5', 'Finished and passed.', '#staff-screen .qb-stage.s-completed, #bs-summary .bs-stage.s-completed'),
        S('btn', 'ink', 'Parts · Assembly · QC · Ready', 'Journey strip in the form header', 'Four steps along the top of the form. Click one to jump to that part of the form.', '#tmh-journey .tmj-step')
      ],
      tips: [
        'Ticking all eleven QC boxes does not finish a build. It waits for the stress sign-off.',
        'A finished build keeps its finish date, even if you save it again.',
        'The summary page shows six steps instead (Booked, Parts, Assembly, QC checks, Stress test, Done). They are the same story.'
      ],
      related: ['qc.finish', 'qc.summary', 'qc.journal']
    },

    {
      id: 'qc.timer',
      module: 'qc',
      title: 'The build timer',
      summary: 'The timer measures how long assembly really took, without breaks. The QC report prints it. Start it when assembly starts, and stop it when the last assembly step is ticked.',
      who: 'Anyone who can edit the build.',
      anchors: [{ sel: '#assembly-section > .section-header-row > h3', place: 'append', small: true }],
      region: ['#assembly-section'],
      keywords: 'build timer start pause resume finish break build time left running warning assembly checks',
      steps: [
        { t: 'Open the build. In **Step 1: PC Assembly Progress**, press **▶ Start Build** when you begin.' },
        { t: 'Going on a break? Press **⏸ Pause**. Press **▶ Resume** when you are back. Breaks are not counted.' },
        { t: 'Tick the five assembly boxes as you finish each one.' },
        { t: 'When all five are ticked, press **■ Finish Build**. The button changes to `✓ Build Finished`.' },
        { t: 'Do this before you close the form, save it, or sign off stress testing.', tip: 'If the timer is still on, a box called `Build timer still on` stops you and asks what to do. Choose **Stop it — build finished**, **Pause it**, or leave it.' }
      ],
      signs: [
        S('text', 'ink', '⏱ 12m 5s', 'Timer reading', 'Active build time so far.', '#build-timer-display'),
        S('text', 'warning', '⏸ 12m 5s', 'Amber timer', 'The timer is paused (a break).', '#build-timer-display.paused'),
        S('text', 'success', '⏱ 1h 5m 0s', 'Green timer', 'The build is finished and this is the final time.', '#build-timer-display.done'),
        S('btn', 'ink', '▶ Start Build', 'Start Build / Finish Build', 'Starts the timer. Then it becomes **■ Finish Build**, and finally `✓ Build Finished`.', '#btn-build-timer'),
        S('btn', 'ink', '⏸ Pause', 'Pause / Resume', 'Stops and restarts the clock for a break.', '#btn-build-pause'),
        S('chip', 'muted', '60% Complete', 'Assembly percentage', 'Each of the five assembly boxes is 20%.', '#build-status-badge')
      ],
      tips: [
        'The start, pause and finish are saved the moment you press them. You do not need to save the whole form.',
        'On the summary page, `Build time` tells you "Timer running" (amber) if a finished build still has its timer on, and flags it in red text under **Flags**.',
        'You cannot finish the timer until all five assembly boxes are ticked.'
      ],
      problems: [
        { q: '"Tick every assembly step before finishing the build."', a: 'Tick all five assembly boxes, then press **■ Finish Build**.' },
        { q: '"Build timer left running?"', a: 'The timer has run for over 12 hours. Pick the time the assembly really ended (it suggests when the first stress test began) and press **Use this time**, or **Keep** the long time.' },
        { q: '"That time is outside the build."', a: 'Pick a time after the timer started and not in the future.' },
        { q: 'The report shows a very long build time', a: 'The timer was left running. Next time, stop it as soon as assembly ends.' }
      ],
      related: ['qc.new', 'qc.finish', 'qc.summary']
    },

    {
      id: 'qc.journal',
      module: 'qc',
      title: 'Timeline and notes on a build',
      summary: 'The `Timeline & notes` box at the top of a saved build shows its journey in eight steps, everything that happened, and a place to add notes for the team or the customer.',
      who: 'Anyone who can open the build form. You can take back a note you wrote for 15 minutes.',
      anchors: [{ sel: '#build-journal .bj-head h3', place: 'append', small: true }],
      region: ['#build-journal'],
      keywords: 'timeline notes journey activity note customer can see internal take back stress run forge assignment',
      steps: [
        { t: 'Open a saved build. Find `Timeline & notes` below **Basic Details**.' },
        { t: 'Read the strip of eight steps: `Created`, `Assigned`, `Parts`, `Assembly`, `QC checks`, `Stress test`, `Finished`, `Handed over`. Each has a date and who did it.' },
        { t: 'Read the `Activity` list on the left. It runs oldest to newest, grouped by day.' },
        { t: 'To add a note, type in `Add a note`. Tick **The customer can see this note** only if the customer should read it.' },
        { t: 'Press **Add note** (or `Ctrl` + `Enter`).', tip: 'A note is internal unless you tick the box. A ticked note shows on the customer\'s tracking page.' },
        { t: 'Wrote it by mistake? Press **Take back** within 15 minutes.' },
        { t: 'Press **Hide** to fold the box away, **Show** to open it again.' }
      ],
      signs: [
        S('dot', 'brand', '✓', 'Pink filled circle', 'That step is done.', '#build-journal .bj-step.is-done .bj-dot'),
        S('dot', 'brand', '4', 'Ringed circle', 'The step in progress now.', '#build-journal .bj-step.is-now .bj-dot'),
        S('dot', 'muted', '6', 'Grey circle', 'A step still to come.', '#build-journal .bj-step.is-wait .bj-dot'),
        S('icon', 'ink', '•', 'Dot in the activity list', 'An event on the build, such as created, saved or a status change.', '#build-journal .bj-item.is-event .bj-ico'),
        S('icon', 'warning', '🔥', 'Flame in the activity list', 'A stress test run.', '#build-journal .bj-item.is-stress .bj-ico'),
        S('icon', 'success', '⚒', 'Hammer in the activity list', 'A Neo Forge test result. Green tint means it passed, red that it failed.', '#build-journal .bj-item.is-forge .bj-ico'),
        S('icon', 'ink', '👤', 'Person in the activity list', 'Someone was given the build, or handed it back.', '#build-journal .bj-item.is-assign .bj-ico'),
        S('icon', 'brand', '🗒', 'Notepad in the activity list', 'A note.', '#build-journal .bj-item.is-note .bj-ico'),
        S('chip', 'muted', 'Internal', 'Grey "Internal" tag', 'Only the team can read this note.', '#build-journal .bj-tag:not(.is-public)'),
        S('chip', 'info', 'Customer sees this', 'Blue "Customer sees this" tag', 'The customer can read this note on their tracking page.', '#build-journal .bj-tag.is-public'),
        S('btn', 'danger', 'Take back', 'Take back', 'Removes your note. It shows for 15 minutes after you write it.', '#build-journal .bj-del'),
        S('chip', 'brand', '2 notes', 'Note count', 'How many notes this build has.', '#build-journal .bj-count')
      ],
      problems: [
        { q: '"Save the build first: notes are added once it has reached the cloud."', a: 'Save the build. Reopen it when it has synced.' },
        { q: '"Notes need the server update that comes with Neo Service 1.21."', a: 'The server has not been updated. Tell the developer.' },
        { q: '"The note was not added: …"', a: 'Read the reason, check the internet, and try again.' }
      ],
      related: ['qc.summary', 'qc.new', 'care.desk']
    },

    {
      id: 'qc.summary',
      module: 'qc',
      title: 'The build summary page',
      summary: 'A full-screen read-only page for one build. The top says what is happening now and how far along it is. Press **Edit** to change anything.',
      who: 'Anyone who can click a card. **Edit** needs a QC role; the Customers desk sees `View only`.',
      anchors: [{ sel: '#bs-summary #bs-title', place: 'append', small: true }],
      region: ['#bs-summary'],
      keywords: 'summary page now line steps glance qc result approved failed re-test flags details activity checks handed over',
      steps: [
        { t: 'Click a build card. The summary opens full screen.' },
        { t: 'Read the **Now** line. It is one sentence: who has the build and what is next.' },
        { t: 'Read the strip of six steps: `Booked`, `Parts`, `Assembly`, `QC checks`, `Stress test`, `Done`.' },
        { t: 'Read the five boxes under it: technician, due date (or finish date), build time, QC result and stress test.' },
        { t: 'Read the **QC result** section. For each test it says what was found and, when needed, **How** to fix it.' },
        { t: 'Read **Flags** on the right. Red is a problem, amber needs attention, blue is information.' },
        { t: 'Press **Edit** (top right) to open the form. Press `Esc` or × to close.' },
        { t: 'When a finished PC has been collected, press **Mark handed over** and confirm.' }
      ],
      signs: [
        S('chip', 'success', '✓', 'Now line: ✓', 'The build is fine or finished.', '#bs-summary .bs-now.is-ok .bs-now-m'),
        S('chip', 'warning', '…', 'Now line: …', 'It is waiting on something, such as parts.', '#bs-summary .bs-now.is-wait .bs-now-m'),
        S('chip', 'brand', '›', 'Now line: ›', 'Work is going on in the shop.', '#bs-summary .bs-now.is-shop .bs-now-m'),
        S('chip', 'danger', '!', 'Now line: !', 'There is a problem, for example the QC report failed.', '#bs-summary .bs-now.is-bad .bs-now-m'),
        S('dot', 'success', '✓', 'Step: done', 'This step is finished.', '#bs-summary .bs-steps .sv2-step.is-done'),
        S('dot', 'brand', '3', 'Step: now', 'The build is at this step.', '#bs-summary .bs-steps .sv2-step.is-now'),
        S('dot', 'muted', '5', 'Step: later', 'Not reached yet.', '#bs-summary .bs-steps .sv2-step.is-todo'),
        S('icon', 'success', '', 'Green glance box', 'Good: for example "On time", "Signed off" or "QC approved".', '#bs-summary .bs-cell.is-ok'),
        S('icon', 'warning', '', 'Amber glance box', 'Watch this: due soon, timer running, a re-test.', '#bs-summary .bs-cell.is-warn'),
        S('icon', 'danger', '', 'Red glance box', 'Late, or QC failed.', '#bs-summary .bs-cell.is-bad'),
        S('icon', 'muted', '', 'Grey glance box', 'Nothing yet, such as "Not tested yet" or "Not started".', '#bs-summary .bs-cell.is-muted'),
        S('chip', 'success', 'QC approved', 'QC result: approved', 'Every test passed.', '#bs-summary .bs-verdict.is-ok'),
        S('chip', 'warning', 'Re-test needed', 'QC result: re-test', 'Some readings must be taken again.', '#bs-summary .bs-verdict.is-warn'),
        S('chip', 'danger', 'QC failed', 'QC result: failed', 'A test did not pass. The list says what to fix.', '#bs-summary .bs-verdict.is-bad'),
        S('chip', 'muted', 'Tests not finished', 'QC result: not finished', 'Some tests are still to run. "Not tested yet" means none have run.', '#bs-summary .bs-verdict.is-muted'),
        S('chip', 'danger', 'Fix', 'Badge: Fix', 'This test failed. Do what the **How** line says, then test again.', '#bs-summary .bs-lv-bad'),
        S('chip', 'warning', 'Re-test', 'Badge: Re-test', 'The reading was missing or wrong. Take it again.', '#bs-summary .bs-lv-warn'),
        S('chip', 'muted', 'Not run', 'Badge: Not run', 'This test has not been run yet.', '#bs-summary .bs-lv-muted'),
        S('chip', 'info', 'Check', 'Badge: Check', 'A note to look at. It is not a failure.', '#bs-summary .bs-lv-info'),
        S('bar', 'success', '', 'Green bar on a test tile', 'That reading passed.', '#bs-summary .bs-tile.is-ok'),
        S('bar', 'warning', '', 'Amber bar on a test tile', 'Close to the limit, or below the target by a little.', '#bs-summary .bs-tile.is-warn'),
        S('bar', 'danger', '', 'Red bar on a test tile', 'That reading failed.', '#bs-summary .bs-tile.is-bad'),
        S('bar', 'brand', '', 'Temperature bar', 'How near the temperature is to its limit.', '#bs-summary .bs-tbar'),
        S('chip', 'danger', 'DOA', 'Red chip on a part', 'The part is dead on arrival or damaged.', '#bs-summary .bs-chip-bad'),
        S('chip', 'warning', 'Awaiting', 'Amber chip on a part', 'The part has not arrived.', '#bs-summary .bs-chip-warn'),
        S('chip', 'muted', 'Customer’s own', 'Grey chip on a part', 'The customer brought this part.', '#bs-summary .bs-part-side .bs-chip:not(.bs-chip-bad):not(.bs-chip-warn)'),
        S('dot', 'danger', '', 'Red dot in Flags', 'A problem: late, damaged, QC failed, or closed but the report says otherwise.', '#bs-summary .bs-flag.bs-flag-red .bs-flag-dot'),
        S('dot', 'warning', '', 'Amber dot in Flags', 'Needs attention: due soon, parts awaited, timer running, a question waiting.', '#bs-summary .bs-flag.bs-flag-amber .bs-flag-dot'),
        S('dot', 'info', '', 'Blue dot in Flags', 'For information: not given to anyone, sign-off pending, not handed over yet.', '#bs-summary .bs-flag.bs-flag-blue .bs-flag-dot'),
        S('btn', 'ink', 'Show every check', 'Show every check', 'Switches between only the open checks and all of them.', '#bs-summary [data-bs="checks"]'),
        S('btn', 'brand', 'Mark handed over', 'Mark handed over / Undo handed over', 'Records that the customer collected the PC. A lead can undo it.', '#bs-summary [data-bs="hand"], #bs-summary [data-bs="unhand"]')
      ],
      tips: [
        'The QC result is the printed report\'s own verdict, so this page never says "passed" while the report says "failed".',
        'The page repaints by itself when the build changes. Your place on it is kept.'
      ],
      problems: [
        { q: '"This build is no longer in the list."', a: 'The build was deleted or moved. Press **Close**.' },
        { q: 'I see `View only` instead of Edit', a: 'You do not have a QC role. Ask a lead.' },
        { q: '"Closed on …, but the QC report says QC failed."', a: 'The build was closed, but a reading fails the report. Open **Edit** and check the readings with a lead before handing the PC over.' }
      ],
      related: ['qc.stages', 'qc.finish', 'qc.journal', 'care.desk']
    },

    {
      id: 'qc.finish',
      module: 'qc',
      title: 'Finishing a build: checks, stress sign-off and the QC report',
      summary: 'A build is finished only when every assembly and QC check is ticked and the tester has signed off the stress test on the Bench. The sign-off must be saved and synced.',
      who: 'Anyone who can edit the build ticks the checks. The stress sign-off is done on the Bench by the technician or QC.',
      before: ['The build assigned, parts verified, and assembly under way.'],
      anchors: [{ sel: '#qc-testing-section .section-header-row > h3', place: 'append', small: true }],
      region: ['#qc-testing-section', '#diagnostics-section', '#assembly-section .checkbox-grid'],
      keywords: 'finish qc checklist eleven checks stress sign-off tortured windows license activation report print pdf thermal benchmark lock check all standard items',
      steps: [
        { t: 'Tick the five assembly boxes in **Step 1**. When all five are ticked, **Step 2: Quality Control Checklist** unlocks.' },
        { t: 'Tick the QC boxes as you check each one. **Check All Standard Items** ticks all eleven at once, so use it only after you have really checked.', tip: 'The Bench opens a build only after the five assembly checks, Cabinet, Socket, RAM, Screws, Windows, Drivers, BIOS and Wi-Fi are ticked. USB and audio are ticked by the Bench\'s port tests, and video by Scan Ports.' },
        { t: 'For Windows, press **Auto-Detect** on the build PC. If it reads `Activated`, the box is ticked for you.', tip: 'The QC report prints what a check read. Ticking the Windows box by hand does not make the report say Activated.' },
        { t: 'Press **🧪 Test on this PC** (on the build PC) to open the Bench: ports, stress test and benchmarks.' },
        { t: 'The tester runs the stress test as long as she wants, then presses "I have tortured this PC enough" and confirms.' },
        { t: 'The build moves to `Completed builds` once the sign-off is saved and synced. You see "QC complete for …: saved, synced and moved to Finished builds."' },
        { t: 'Print the report with **🖨️ Print QC Report**, or save it with **💾 Save as PDF**. From the finished table you can use **Print** or **PDF**.' },
        { t: 'Send the customer the link with **🔗 Tracking link** or **💬 WhatsApp**. When they collect the PC, press **Mark handed over** on the summary.' }
      ],
      signs: [
        S('text', 'muted', '🔒 QC Checklist unlocks when PC Assembly is 100% Completed.', 'Frosted QC panel', 'Finish and tick all five assembly boxes first.', '#qc-testing-section.locked .locked-overlay'),
        S('text', 'muted', '🔒 Thermal & benchmark results appear…', 'Frosted results panel', 'Results appear after the Testing Client has run this build.', '#diagnostics-section.locked .locked-overlay'),
        S('chip', 'muted', '6 / 11', 'QC counter', 'How many of the eleven QC boxes are ticked. It turns green at 11 / 11.', '#qc-status-badge'),
        S('btn', 'ink', 'Check All Standard Items', 'Check All Standard Items', 'Ticks all eleven QC boxes in one go.', '#btn-qc-check-all'),
        S('chip', 'success', 'Activated', 'Activation State: green', 'Windows is activated on this PC.', '#modal-activation-status.green'),
        S('chip', 'danger', 'Not Activated', 'Activation State: red', 'Windows is not activated. Activate it before handover.', '#modal-activation-status.red'),
        S('chip', 'muted', 'Unverified', 'Activation State: grey', 'Not checked yet. Press **Auto-Detect** on the build PC.', '#modal-activation-status:not(.green):not(.red)'),
        S('btn', 'brand', 'Auto-Detect', 'Auto-Detect (license)', 'Reads this PC\'s Windows activation. Only meaningful on the build PC itself.', '#btn-admin-detect-license'),
        S('bar', 'brand', '60%', 'Stress Testing Progress bar', 'Time under load against 30 minutes. It stops at 90% until the tester signs off.', '#modal-stress-bar'),
        S('bar', 'success', '100%', 'Green stress bar', 'Stress testing has been signed off.', '#modal-stress-bar.complete'),
        S('text', 'success', '85', 'Green number box', 'This reading is inside the limit set in Settings.', '#diagnostics-section .diag-pass'),
        S('text', 'danger', '95', 'Red number box', 'This reading is outside the limit (too hot, or too slow).', '#diagnostics-section .diag-fail'),
        S('chip', 'muted', 'Healthy', 'SSD health badge', 'The drive\'s health as the Bench read it.', '#modal-ssd-health-badge')
      ],
      tips: [
        'Ticking all eleven QC boxes alone does not finish a build. It stays in `QC Stress Testing` until the sign-off.',
        'The printed report ends with one stamp: `QC APPROVED`, `QC FAILED`, `RE-TEST NEEDED` or `PENDING`.',
        'The temperature limits, the Cinebench and FurMark minimums are set in Settings. The SSD limit follows the drive\'s own type and speed rating.'
      ],
      problems: [
        { q: '"Signed off, but it could not sync yet, so the build stays in active builds."', a: 'Check the internet, then press the sign-off again on the Bench.' },
        { q: '"Run the stress test at least once before signing off."', a: 'Run a stress test on the Bench first.' },
        { q: 'The Bench card says "🔒 N checks to tick"', a: 'Open the build and tick the checks it lists, then save.' },
        { q: '"Report generation failed" or "Report renderer failed to load"', a: 'Tell the developer. Do not print an empty report.' },
        { q: 'The build still shows as active after I ticked everything', a: 'The stress sign-off has not been saved and synced yet.' }
      ],
      related: ['qc.stages', 'qc.timer', 'qc.summary', 'testrun.start', 'bench.board']
    },

    {
      id: 'qc.flags',
      module: 'qc',
      title: 'Raising and clearing flags',
      summary: 'A flag tells the sales executive about a problem on a build. Flags also show on the bell at the top of the QC board.',
      who: 'Anyone who can edit the build can raise a flag.',
      anchors: [{ sel: '#staff-screen .notif-head > span', place: 'append', small: true }],
      region: ['#notif-panel', '#flag-modal'],
      keywords: 'flag raise problem bell notification critical info needs attention resolve sales executive',
      steps: [
        { t: 'Open the build. In **Component Verification**, **Step 1** or **Step 2**, press **⚑ Flag**.' },
        { t: 'Choose **How serious is it?**: `Info — worth noting`, `Needs attention`, or `Critical — build is blocked`.' },
        { t: 'Type what is wrong under **What\'s the issue?**.' },
        { t: 'Press **Raise flag**. You see "Flag raised — <name> has been notified."' },
        { t: 'To read flags, press the 🔔 bell. Press **Open ticket** to go to the build.' },
        { t: 'When the problem is solved, press **Mark resolved**.' }
      ],
      signs: [
        S('btn', 'ink', '⚑ Flag', 'Flag button', 'Opens the "Raise a flag" box for this section.', '#ticket-form .flag-btn'),
        S('chip', 'danger', '3', 'Red number on the bell', 'How many flags are open.', '#notif-badge'),
        S('dot', 'info', '', 'Blue edge: Info', 'Worth noting.', '#notif-list .notif-item.sev-info'),
        S('dot', 'warning', '', 'Amber edge: Needs attention', 'Someone should look at it.', '#notif-list .notif-item.sev-warn'),
        S('dot', 'danger', '', 'Red edge: Critical', 'The build is blocked. The bell also pulses a few times.', '#notif-list .notif-item.sev-critical')
      ],
      problems: [
        { q: '"Describe the issue first."', a: 'Type something in the box before pressing **Raise flag**.' },
        { q: '"No cloud connection — flags need to reach the team."', a: 'Check the internet and try again.' },
        { q: '"The flags table isn\'t set up yet…"', a: 'Tell the developer.' },
        { q: '"…no sales executive set on this build yet."', a: 'The flag is still saved, but nobody is told. Choose a sales executive on the build.' }
      ],
      related: ['qc.new', 'qc.list']
    },

    {
      id: 'qc.after',
      module: 'qc',
      title: 'QC after a service',
      summary: 'The `After service` tab lists Service tickets whose customers asked for a QC test. Test the PC on the Bench and print the report.',
      who: 'Anyone who can open QC.',
      anchors: [{ sel: '#staff-screen .qc-tabs', place: 'append', small: true }],
      region: ['#qc-service-root'],
      keywords: 'after service tab bench test stability game fps goals customer words passed not passed report',
      steps: [
        { t: 'Open **QC** and press the **After service** tab. The number on it is how many tests are waiting or running.' },
        { t: 'Look at `Waiting for the bench`. Each card shows the customer, the ticket and what they want checked.' },
        { t: 'Press **Start the bench test**. The bench runs a health check, a CPU and GPU stability test, then the customer\'s goals.' },
        { t: 'The card moves to `Being tested`, then to `Done`. Done cards stay for 7 days.' },
        { t: 'On a done card, press **Print the QC report**.' },
        { t: 'Click the card to open the Service ticket.' }
      ],
      signs: [
        S('chip', 'brand', '2', 'Number on the tab', 'Tests waiting or being run.', '#qc-service-n'),
        S('dot', 'warning', '', 'Amber stripe', 'Waiting for the bench.', '#qc-service-root .qcs-card.is-queued'),
        S('dot', 'brand', '', 'Pink stripe', 'Being tested now.', '#qc-service-root .qcs-card.is-testing'),
        S('dot', 'success', '', 'Green stripe', 'Passed.', '#qc-service-root .qcs-card.is-passed'),
        S('dot', 'danger', '', 'Red stripe', 'Did not pass.', '#qc-service-root .qcs-card.is-failed'),
        S('chip', 'success', '✓ Passed', 'Passed badge', 'The test passed.', '#qc-service-root .qcs-verdict.ok'),
        S('chip', 'danger', '✕ Not passed', 'Not passed badge', 'The test did not pass.', '#qc-service-root .qcs-verdict.bad'),
        S('chip', 'info', 'Game', 'Game tag', 'A game the customer plays, with its settings and a target FPS.', '#qc-service-root .qcs-goal.k-game .qcs-goal-k'),
        S('chip', 'warning', 'Work', 'Work tag', 'The work that used to fail, with a time limit if given.', '#qc-service-root .qcs-goal.k-work .qcs-goal-k'),
        S('chip', 'brand', 'Paid ₹500', 'Paid chip', 'The customer paid for this test. "Free" is shown when there is no charge.', '#qc-service-root .qcs-chip.paid'),
        S('btn', 'ink', 'Start the bench test', 'Bench test button', 'Opens the bench test for this PC. It says "Open the bench test" once it is running.', '#qc-service-root .qcs-bench')
      ],
      related: ['service.qc', 'bench.board', 'qc.list']
    },

    {
      id: 'qc.lead',
      module: 'qc',
      title: 'Lead-only actions on a build',
      summary: 'A few actions on a build are for QC leads only: changing the deadline, deleting a build, and undoing "handed over".',
      who: 'QC leads (rank 3 and up). Others do not see these buttons.',
      anchors: [{ sel: '#btn-delete-ticket', place: 'before', small: true }],
      region: ['#btn-delete-ticket', '#btn-change-deadline'],
      keywords: 'lead change deadline delete build remove undo handed over take back no restore',
      steps: [
        { t: 'To change a deadline, open the build and press **Change** beside **Deadline**. Pick the new date and time and press **Save Ticket**. The change is written in the build\'s history.' },
        { t: 'To undo "handed over", open the finished build\'s summary and press **Undo handed over**. It returns to the finished builds.' },
        { t: 'To delete a build, open it and press **🗑️ Delete** at the bottom. Read the question carefully, then press **Delete**.', tip: 'A deleted build cannot be put back. Nobody is asked for a reason. Be sure before you press it.' }
      ],
      signs: [
        S('btn', 'ink', 'Change', 'Change (deadline)', 'Unlocks the deadline box. Leads only.', '#btn-change-deadline'),
        S('btn', 'danger', '🗑️ Delete', 'Delete', 'Removes the build from this PC and the cloud. It cannot be restored.', '#btn-delete-ticket')
      ],
      problems: [
        { q: '"Only a QC lead can change a deadline."', a: 'Ask a lead to change it.' },
        { q: '"Only a Builds lead can delete a build."', a: 'Ask a lead. Deleting is for leads only.' },
        { q: '"Deleted on this PC, but not in the cloud…"', a: 'The cloud kept the build, so it comes back at the next sync. Check the internet connection, then delete it again. If it still comes back, your account may not be allowed to delete builds: ask the developer.' }
      ],
      related: ['qc.assign', 'qc.new', 'qc.summary']
    }
  ]);
})();
