/* Help guides: Service (service.js, service-intake.js, ticket-summary.js, ticket-delete.js, photo-tray.js). */
(function () {
  'use strict';
  if (!window.NeoHelp) return;

  NeoHelp.addMany([
    {
      id: 'service.board',
      module: 'service',
      title: 'The Service board',
      summary: 'Every open repair, visit and remote job, in columns by step. Each card says **whose turn it is**, who has it, and whether it is late.',
      who: 'Anyone with a Service role (desk, tech or lead). Leads see everything; a technician sees phone numbers only on tickets that are theirs.',
      screen: 'service-screen',
      anchors: [{ sel: '#service-screen > .navbar', place: 'append', big: true }],
      region: ['#service-screen > .navbar', '#sv-toolbar', '#sv-root'],
      keywords: 'board service tickets columns kpi late search mine history queue to assign visits',
      before: [
        'A card is **late** when the promised date has passed or the job has sat in its step longer than that step allows. The word "late" is always written on the card, not only shown in red.',
        'Tickets closed more than about two days ago are not on the board. Find them with **History**.'
      ],
      steps: [
        { t: 'Open **Service** on the left supertab. The line at the top (for example `12 open · 2 late · 3 with no technician`) is the day at a glance.' },
        { t: 'Use the three buttons **Board**, **To assign** and **Visits** to change the view. The small number on **To assign** is tickets nobody has; on **Visits** it is visits today.' },
        { t: 'Narrow the list with `All`, `In-store`, `On-site` or `Remote`, tick **Mine only** to see your own, or type in the search box.', tip: 'Search matches name, phone (3 or more digits), ticket code, device, serial, technician and area.' },
        { t: 'Read the six tiles: **Open**, **Late**, **No technician**, **Waiting on customer**, **Visits today**, **Ready to collect**. Click a tile to show only those tickets; click it again to show everything.' },
        { t: 'Read the columns left to right. In the shop: `Received`, `Diagnosing`, `Quote`, `Repair`, `Testing`, `Ready`. On-site and remote jobs have their own row underneath: `To book`, `Booked`, `On the way`, `Working`, `Done`.' },
        { t: 'Click a card to open its summary page. Press **Edit** there for the full panel.' },
        { t: 'Press **+ New ticket** to take in a new job. Press **History** for finished work.' },
        { t: 'The strip at the bottom, **Closed today**, shows what was handed over today. It empties overnight.' }
      ],
      signs: [
        { look: { kind: 'chip', tone: 'info', text: 'On us' }, name: 'Blue tag: On us', means: 'It is the shop\'s turn. We have to do something next.', match: '#sv-root .sv2-sb-turn.t-shop' },
        { look: { kind: 'chip', tone: 'warning', text: 'Customer\'s turn' }, name: 'Amber tag: Customer\'s turn', means: 'We are waiting for the customer: a quote answer, collection, or sign-off.', match: '#sv-root .sv2-sb-turn.t-customer' },
        { look: { kind: 'chip', tone: 'violet', text: 'At ASUS' }, name: 'Violet tag: Supplier or "At <vendor>"', means: 'A supplier or the manufacturer has it: a part on order, or a warranty part away.', match: '#sv-root .sv2-sb-turn.t-third_party' },
        { look: { kind: 'chip', tone: 'muted', text: 'Done' }, name: 'Grey tag: Done', means: 'Nobody is waiting. The ticket is closed.', match: '#sv-root .sv2-sb-turn.t-nobody' },
        { look: { kind: 'chip', tone: 'danger', text: 'late' }, name: 'Red tag: late', means: 'The promised date has passed, or the ticket has been in this step longer than allowed. The card also gets a red border and a red time.', match: '#sv-root .sv2-late, #sv-root .ops-late, #sv-root .sv2-sb-card.is-late' },
        { look: { kind: 'chip', tone: 'warning', text: 'due soon' }, name: 'Amber tag: due soon', means: 'The ticket has used three quarters of the time its step allows, or the promise is due within a day. The card gets an amber border.', match: '#sv-root .sv2-soon, #sv-root .ops-soon, #sv-root .sv2-sb-card.is-soon' },
        { look: { kind: 'bar', tone: 'warning' }, name: 'Amber bar on the card\'s left edge', means: 'High priority.', match: '#sv-root .sv2-sb-card.p-high' },
        { look: { kind: 'bar', tone: 'danger' }, name: 'Red bar on the card\'s left edge', means: 'Urgent priority.', match: '#sv-root .sv2-sb-card.p-urgent' },
        { look: { kind: 'chip', tone: 'danger', text: 'Urgent' }, name: 'Priority badge', means: 'Shown on a card only for **High** (amber) or **Urgent** (red). Normal and Low are not shown on cards.', match: '#sv-root .sv2-sb-tags .ops-prio, #sv-root .sv2-sb-tags .sv2-pri' },
        { look: { kind: 'chip', tone: 'violet', text: 'RMA 1' }, name: 'Violet RMA tag', means: 'This ticket has open warranty parts. Hover to see which ones.', match: '#sv-root .sv2-sb-rma' },
        { look: { kind: 'text', tone: 'danger', text: 'No technician yet' }, name: 'Red "No technician yet"', means: 'Nobody has this ticket. Assign it.', match: '#sv-root .sv2-sb-notech' },
        { look: { kind: 'icon', tone: 'brand', text: 'AK' }, name: 'Round initials', means: 'The technician who has the ticket.', match: '#sv-root .sv2-sb-av' },
        { look: { kind: 'text', tone: 'muted', text: '2.4d' }, name: 'Time at the top right of a card', means: 'How long the ticket has been in this step. It turns red when the card is late.', match: '#sv-root .sv2-sb-time' },
        { look: { kind: 'icon', tone: 'ink', text: '⌂' }, name: 'Shop-front icon', means: 'An in-store ticket. The map pin means on-site; the monitor means remote.', match: '#sv-root .ops-ic-in_store, #sv-root .ops-ic-on_site, #sv-root .ops-ic-remote, #sv-toolbar .ops-ic' },
        { look: { kind: 'icon', tone: 'ink', text: '☎' }, name: 'Channel icon', means: 'How the job came in: walking person (Walk-in), phone, chat bubble (WhatsApp), globe (Website), parcel (Courier), ID badge (Staff).', match: '#sv-root .ops-ic-walk_in, #sv-root .ops-ic-phone, #sv-root .ops-ic-whatsapp, #sv-root .ops-ic-website, #sv-root .ops-ic-courier, #sv-root .ops-ic-staff' },
        { look: { kind: 'dot', tone: 'brand', text: '1' }, name: 'Numbered dot on a column', means: 'The column\'s step number. It matches the step bar on the ticket.', match: '#sv-root .sv2-sb-dot' },
        { look: { kind: 'chip', tone: 'danger', text: '2' }, name: 'Red count on a column', means: 'That column holds late tickets. Hover to see how many.', match: '#sv-root .sv2-sb-count.has-late' },
        { look: { kind: 'chip', tone: 'brand', text: 'Customer asks' }, name: 'Customer asks (pink)', means: 'The customer has asked a question that nobody has answered yet. Answer it on the ticket summary.', match: '#sv-root .cb-chip.ask' },
        { look: { kind: 'chip', tone: 'danger', text: 'Update promised today' }, name: 'Update promised … (red when due)', means: 'The desk promised the customer an update. It turns red on the day.', match: '#sv-root .cb-chip.due, #sv-root .cb-chip' },
        { look: { kind: 'text', tone: 'muted', text: 'Told 2h ago' }, name: 'Told … ago', means: 'When the customer was last told something. A WhatsApp that was only opened does not count.', match: '#sv-root .cb-told' },
        { look: { kind: 'dot', tone: 'brand' }, name: 'Pulsing dot on the Service icon', means: 'A customer question is waiting for the service desk.', match: '#app-rail .rail-item[data-section="service"]' },
        { look: { kind: 'chip', tone: 'danger', text: 'Late 2' }, name: 'Late tile', means: 'Tickets that are late. The number is red when it is above zero.', match: '#sv-root .sv2-kpi.t-late, #sv-root .ops-kpi-late' },
        { look: { kind: 'chip', tone: 'warning', text: 'Waiting on customer' }, name: 'Waiting on customer tile (amber)', means: 'Tickets whose turn is the customer\'s. This is your phone list.', match: '#sv-root .sv2-kpi.t-cust, #sv-root .ops-kpi-customer' },
        { look: { kind: 'chip', tone: 'success', text: 'Ready to collect' }, name: 'Ready to collect tile (green)', means: 'Tickets finished and waiting for the customer.', match: '#sv-root .sv2-kpi.t-ready, #sv-root .ops-kpi-ready' },
        { look: { kind: 'chip', tone: 'violet', text: 'Visits today' }, name: 'Visits today tile (violet)', means: 'On-site and remote jobs booked for today. Clicking opens **Visits**.', match: '#sv-root .sv2-kpi.t-visits, #sv-root .ops-kpi-vendor' },
        { look: { kind: 'chip', tone: 'brand', text: 'No technician' }, name: 'No technician tile (pink)', means: 'Tickets nobody has yet. Clicking opens **To assign**.', match: '#sv-root .sv2-kpi.t-queue, #sv-root .ops-kpi-queue' },
        { look: { kind: 'chip', tone: 'info', text: 'Open' }, name: 'Open tile (teal)', means: 'All open tickets. Clicking clears any filter.', match: '#sv-root .sv2-kpi.t-open, #sv-root .ops-kpi-shop' }
      ],
      tips: [
        'The board redraws itself every minute, so "late" updates on its own. There is no refresh button.',
        'Your view (Board, To assign or Visits) and your type filter are remembered on this PC.'
      ],
      problems: [
        { q: '"Loading tickets…" does not go away, or "Could not load service tickets"', a: 'Check the internet and that you are signed in. Press **Try again**.' },
        { q: 'A yellow bar says part of the data could not load', a: 'What you see is still real. Press **Try again** in the bar.' },
        { q: '"Demo data. Nothing here is real and nothing can be changed."', a: 'Practice data is on. Press **Open Settings** and turn it off in Settings → Operations.' },
        { q: 'I cannot find an old ticket', a: 'Press **History**. The board shows only open tickets and the ones closed today.' },
        { q: '"The service status model did not load. Restart the app."', a: 'Close and reopen Neo Service.' }
      ],
      related: ['service.intake', 'service.ticket', 'service.stages', 'service.assign', 'service.summary', 'care.desk', 'acct.history']
    },

    {
      id: 'service.intake',
      module: 'service',
      title: 'Taking in a machine (New ticket)',
      summary: 'One form with seven sections, filled in whatever order the customer talks. The ticket is made once, even if the internet drops.',
      who: 'Anyone with a Service role. Only leads can change the priority.',
      anchors: [{ sel: '#sv-intake-root #svi-title', place: 'append' }],
      region: ['#sv-intake-root .svi-head', '#sv-intake-root .svi-shell'],
      keywords: 'new ticket intake counter walk-in phone whatsapp customer data password serial photo fault priority estimate',
      before: [
        'For a machine on the counter: the customer\'s name and mobile number, and the machine itself.',
        'You will need at least one **condition photo** of each item that is here now.',
        'Ask the customer about their data. We never back it up.'
      ],
      steps: [
        { t: 'Press **+ New ticket**. Section **1 How did it come in?**: pick `Walk-in`, `Phone`, `WhatsApp`, `Website`, `Courier` or `Staff`.', tip: 'Walk-in, Courier and Staff assume the machine is here. Phone, WhatsApp and Website assume it is not here yet.' },
        { t: 'For WhatsApp you can paste the chat and press **Fill from chat**.' },
        { t: 'Section **2 Where is the work?**: pick `In-store`, `On-site` or `Remote`. A fault can suggest another one; a small note offers **Switch to …**.' },
        { t: 'Section **3 Customer**: type the **Name**, then the **Phone**. The box under them tells you if this number has been here before. If it says a ticket is open, press **Open** instead of making a second one.' },
        { t: 'Section **4 Items received** (In-store): answer **Is it here now?**, then for each item pick what it is, where it is from, the serial (tick **Serial number**), **Powers on?**, **Came with**, **Condition**, and add condition photos. Press **+ Add item** for more.' },
        { t: 'On-site and remote jobs have a single **Device** line instead.' },
        { t: 'Section **5 Fault**: open the problem list, tick one or more problems, or use **Not in the list?** to add your own with an estimate. Add what the customer said in their own words.' },
        { t: 'Read the summary under it: **Priority**, **Category** and **Estimate**. Leads can change the priority and must say why. Add **Customer needs it by** if they gave a date.' },
        { t: 'Section **6** changes with the type. In-store: **Data and passwords** (the customer\'s data answer, and a device password if they use one). On-site: **Visit details** (address, area, pincode, Maps link). Remote: **Remote session** (tool, session ID, consent).' },
        { t: 'Section **7 Assign a technician**: optional. Pick one and add remarks for the technician.' },
        { t: 'Press **Create ticket**, or **Create and message customer** to open WhatsApp too.' },
        { t: 'Give the customer the **code** shown. Wait for the photos to finish saving, then press **Close** (or **Open ticket**, **New intake**).', tip: 'The customer follows their ticket with the code and the last 4 digits of their phone number.' }
      ],
      signs: [
        { look: { kind: 'btn', tone: 'ink', text: 'In-store' }, name: 'Type cards', means: 'Where the work happens. The selected card is highlighted. A small `Suggested from the fault` badge shows when the fault points to another type.', match: '#sv-intake-root .svi-type' },
        { look: { kind: 'chip', tone: 'brand', text: 'Suggested from the fault' }, name: 'Suggested badge', means: 'The problem you picked usually needs this kind of job. You can still choose another.', match: '#sv-intake-root .svi-type-sug, #sv-intake-root .svi-type.is-suggested' },
        { look: { kind: 'chip', tone: 'success', text: 'No visible damage' }, name: 'Green condition chip', means: 'The one "good" condition. Ticking it clears the damage chips.', match: '#sv-intake-root .svi-chip-ok' },
        { look: { kind: 'bar', tone: 'danger' }, name: 'Red outline on a field', means: 'This field needs fixing. The message is written under the section.', match: '#sv-intake-root .svi-invalid, #sv-intake-root .svi-item.has-error' },
        { look: { kind: 'chip', tone: 'warning', text: 'We don\'t back up customer data…' }, name: 'Amber notice about data', means: 'Tell the customer to back up their own drives before they leave the machine. Neo Tokyo is not responsible for data on it.', match: '#sv-intake-root .svi-notice' },
        { look: { kind: 'chip', tone: 'warning', text: 'CODE is open' }, name: 'Amber "<code> is open"', means: 'This number already has an open ticket. Open it instead of making another.', match: '#sv-intake-root .svi-warn' },
        { look: { kind: 'chip', tone: 'info', text: 'RM-… is open' }, name: 'Blue box: RMA is open', means: 'This customer has a warranty part open. **Open** takes you to it.', match: '#sv-intake-root .svi-info' },
        { look: { kind: 'bar', tone: 'success' }, name: 'Green edge on the customer box', means: 'A returning customer was found for this number.', match: '#sv-intake-root .svi-lk-head.is-found' },
        { look: { kind: 'chip', tone: 'danger', text: 'Priority Urgent' }, name: 'Priority chip in the summary', means: 'Worked out from the fault, the customer and any date. The reasons are written beside it.', match: '#sv-intake-root .svi-prio' },
        { look: { kind: 'chip', tone: 'warning', text: 'No photos yet · at least 1 needed' }, name: 'Photo tray count', means: 'It turns amber while the tray has fewer photos than needed.', match: '#sv-intake-root .svi-tray.is-short' },
        { look: { kind: 'text', tone: 'warning', text: 'needed for this part' }, name: 'Serial number, needed for this part', means: 'Graphics cards, power supplies, SSDs, RAM and motherboards need a serial or a photo of the label. The tick is locked on.', match: '#sv-intake-root .svi-serial-need' },
        { look: { kind: 'btn', tone: 'brand', text: 'Create ticket' }, name: 'Create ticket (pink)', means: 'Makes the ticket. While it works it says `Creating…`.', match: '#svi-create' }
      ],
      tips: [
        'The Enter key never submits this form, because a barcode scanner types Enter after the serial.',
        'Closing a form with typed work asks first: **Discard** or **Keep editing**.',
        'The device password is saved first, then the technician, then the remarks, then the photos one by one. A failed photo stays in the list with **Retry**.'
      ],
      problems: [
        { q: '"Enter the customer\'s mobile number — 10 digits, or with the country code for a number outside India."', a: 'Fix the phone number.' },
        { q: '"Enter the customer\'s name." or "That email doesn\'t look right."', a: 'Type the name. Fix or clear the email.' },
        { q: '"Say where it\'s from — "Not sure" is fine."', a: 'Pick `Neo Tokyo build`, `Bought elsewhere` or `Not sure` on each item.' },
        { q: '"A build ticket id starts with t_ …"', a: 'Copy the id from the build with **Find**, or leave it empty.' },
        { q: '"The purchase date is in the future."', a: 'Correct the date.' },
        { q: '"A <part> needs its serial — type it, or add a photo of the label."', a: 'Type the serial or press **Add label photo**. For other items: "Type the serial or add a photo of the label — or untick Serial number."' },
        { q: '"Add at least one condition photo of this item (Condition or Damage)."', a: 'Add a photo in the item\'s tray, and set its role to Condition or Damage.' },
        { q: '"Pick a problem, or write what the customer says is wrong."', a: 'Tick a problem or write the customer\'s words.' },
        { q: '"Name the new category under "Not in the list?"."', a: 'Type the name of the new category.' },
        { q: '"The "needs it by" date has already passed."', a: 'Choose a date from today on, or clear it.' },
        { q: '"Say why you changed the priority."', a: 'Leads: type a reason next to the priority.' },
        { q: '"Ask the customer about the data on it and pick their answer — we don\'t back it up."', a: 'Pick one of the three answers. It is needed when the machine is here now.' },
        { q: '"That password is too long — keep it under 500 characters."', a: 'Shorten it.' },
        { q: '"Add the site address, or at least the area."', a: 'On-site jobs need one of them. Also: "A pincode is 6 digits." and "Paste a Maps link that starts with https://, or leave it empty."' },
        { q: '"Only the session ID goes here — never a password."', a: 'Remote jobs: write only the session ID the customer reads out.' },
        { q: '"The "until" time must be after the "from" time."', a: 'Fix the customer\'s free window.' },
        { q: '"Couldn\'t create the ticket … Your form is still here; trying again won\'t make a duplicate."', a: 'Press **Create ticket** again.' },
        { q: '"The server didn\'t confirm the ticket. Check the board before trying again."', a: 'Look on the board for the customer\'s name first.' },
        { q: '"Demo data is on, so the ticket wasn\'t created."', a: 'Turn demo data off in Settings.' },
        { q: '"Finish or cancel the intake that is open first."', a: 'Another new ticket is half-filled. Finish or cancel it.' },
        { q: '"The device password didn\'t save"', a: 'Press **Retry**, or set it later from the ticket\'s Details.' }
      ],
      related: ['service.photos', 'service.board', 'service.assign', 'service.stages', 'care.find', 'rma.new']
    },

    {
      id: 'service.photos',
      module: 'service',
      title: 'Photos on a ticket',
      summary: 'Photos are the proof of how a machine came in and how it left. Each photo has a **role**. Some roles are always private and can never reach the customer.',
      who: 'Anyone with a Service role can add photos. Only leads can delete one.',
      region: ['#sv-intake-root .svi-tray', '#sv2-ph-tray', '#sv2-ph-gallery', '#svd-custody-tray'],
      keywords: 'photo camera webcam upload condition damage serial invoice private customer visible gallery',
      before: ['Good light. Fill the frame with the part. For a serial, fill the frame with the label.'],
      steps: [
        { t: 'Open the ticket (press **Edit** on its summary) and choose the **Photos** tab.' },
        { t: 'Drop photos on the tray, paste with `Ctrl+V`, choose files, or use the webcam (**Capture**, then **Close**).' },
        { t: 'On each thumbnail pick **what this photo shows** and, if useful, type a remark such as "dent on the rear-left".' },
        { t: 'Press **Upload**. The line beside it counts `Uploading 2 of 5…`.', tip: 'Photos that fail stay in the tray with their error, so you can try again. Do not close the ticket until they are done.' },
        { t: 'In **On this ticket**, tick **Show customer** on a photo you want the customer to see on their tracking page.' }
      ],
      signs: [
        { look: { kind: 'chip', tone: 'success', text: 'Condition' }, name: 'Condition badge (teal)', means: 'How the item looked when it arrived.', match: '#sv-job-body .svi-role-badge.role-condition, .svi-role-badge.role-condition' },
        { look: { kind: 'chip', tone: 'danger', text: 'Damage' }, name: 'Damage badge (red)', means: 'A mark, crack or dent.', match: '.svi-role-badge.role-damage' },
        { look: { kind: 'chip', tone: 'violet', text: 'Serial number' }, name: 'Serial number badge (violet)', means: 'A photo of the serial label. Always private.', match: '.svi-role-badge.role-serial_label' },
        { look: { kind: 'chip', tone: 'info', text: 'Invoice' }, name: 'Invoice badge (blue)', means: 'A bill or invoice. Always private. Can be a PDF.', match: '.svi-role-badge.role-invoice, .svi-role-badge.role-vendor_doc' },
        { look: { kind: 'chip', tone: 'warning', text: 'During the work' }, name: 'During the work badge (amber)', means: 'Taken while the repair is going on.', match: '.svi-role-badge.role-during' },
        { look: { kind: 'chip', tone: 'success', text: 'After the work' }, name: 'After the work badge', means: 'Taken when the repair is finished.', match: '.svi-role-badge.role-after' },
        { look: { kind: 'bar', tone: 'success' }, name: 'Green edge on a photo', means: 'The customer can see this photo on their tracking page.', match: '#sv2-ph-gallery .svi-g.shown' },
        { look: { kind: 'btn', tone: 'ink', text: 'Show customer' }, name: 'Show customer tick', means: 'Lets the customer see this photo. It does not appear on private roles (Invoice, Serial number).', match: '#sv2-ph-gallery .svi-g-vis' },
        { look: { kind: 'chip', tone: 'violet', text: 'RMA' }, name: 'Violet RMA tag above a group', means: 'These photos belong to a warranty part linked to this ticket. You can look but not change them here.', match: '#sv2-ph-rma .sv2-tag.rma' },
        { look: { kind: 'btn', tone: 'danger', text: 'Delete' }, name: 'Delete on a photo', means: 'Leads only. It asks first, and a deleted photo cannot be brought back.', match: '#sv2-ph-gallery .svi-g-del' }
      ],
      tips: [
        'The role also sets who may see it. Invoice, Serial number, Vendor document, Receipt / job sheet and Delivery challan photos are never shown to a customer.',
        'A tray holds up to 30 photos and each can be up to 15 MB. Only invoice-type roles accept PDFs.'
      ],
      problems: [
        { q: '"A tray holds up to 30 photos." / "<name> is over 15 MB."', a: 'Upload this batch first, or choose a smaller photo.' },
        { q: '"Add a photo first."', a: 'The tray is empty. Add at least one photo, then press **Upload**.' },
        { q: '"N uploaded, M failed … they are still in the tray, try again"', a: 'Press **Upload** again.' },
        { q: '"Couldn\'t take the picture. Try again." / the camera does not start', a: 'Allow the camera, close other apps using it, and press the camera button again.' },
        { q: 'A remark shows "Didn\'t save"', a: 'Click in the box and click away again to retry.' }
      ],
      related: ['service.intake', 'service.ticket', 'service.summary', 'rma.new']
    },

    {
      id: 'service.ticket',
      module: 'service',
      title: 'The ticket panel',
      summary: 'Where you change a ticket. At the top: the step bar, whose turn it is, and the **Next step** button. Then the action row, five tabs, and the move box.',
      who: 'Anyone with a Service role. Some buttons need more: Priority is leads only; field buttons are for the technician on the ticket or a lead.',
      anchors: [{ sel: '#sv-job-modal #sv-job-title', place: 'append' }],
      region: ['#sv-job-modal'],
      keywords: 'ticket panel details items visit photos notes move box next step save changes password tracking link customer view',
      steps: [
        { t: 'Click a card, then **Edit** on the summary page. The panel opens with the customer\'s name, then the device in bold and the type, channel, category and code.' },
        { t: 'Look at the **step bar** and the sentence beside it: it says whose turn it is and how long the ticket has been in this stage.' },
        { t: 'Press the big pink **Next step** button for the usual next move. Other moves are in the smaller buttons beside it, or in **Another move…**.' },
        { t: 'Use the action row: **Assign… / Move…**, **Release…**, **Message ▾**, **Copy tracking link**, **Customer view**, **Convert to RMA…**.' },
        { t: '**Details** tab: customer, category, data answer, device password, promised date, fault, diagnosis, work done. Press **Save changes** — it saves only what you changed.' },
        { t: 'Under the details: the latest **Quote**, then **Move this ticket on**, where you pick a stage, add a note the customer can read, and press **Move**.' },
        { t: '**Items** tab: what we hold, **+ Add item**, **Edit**, **Send for RMA…**, and any warranty parts waiting.' },
        { t: '**Visit** (or **Session**) tab for on-site and remote jobs. **Photos** and **Notes** tabs: see their own guides.' },
        { t: 'Close with **×**. If you have unsaved work it asks `Leave without saving?`', tip: 'Leave only if you are sure. **Stay** keeps what you typed.' }
      ],
      signs: [
        { look: { kind: 'dot', tone: 'brand', text: '✓' }, name: 'Pink tick in the step bar', means: 'A step already done.', match: '#sv-job-ball .sv2-step.is-done .sv2-step-dot' },
        { look: { kind: 'dot', tone: 'brand', text: '3' }, name: 'Pink ringed number', means: 'The step the ticket is on now. A small pink word under it is the exact stage.', match: '#sv-job-ball .sv2-step.is-now .sv2-step-dot, #sv-job-ball .sv2-step-s' },
        { look: { kind: 'dot', tone: 'muted', text: '5' }, name: 'Plain grey number', means: 'A step still to come.', match: '#sv-job-ball .sv2-step.is-todo .sv2-step-dot' },
        { look: { kind: 'chip', tone: 'info', text: 'With us — …' }, name: 'Teal sentence: With us', means: 'It is our turn.', match: '#sv-job-ball .sv-ball-shop' },
        { look: { kind: 'chip', tone: 'warning', text: 'Waiting for you — …' }, name: 'Amber sentence', means: 'We are waiting for the customer.', match: '#sv-job-ball .sv-ball-customer' },
        { look: { kind: 'chip', tone: 'violet', text: 'Waiting for ASUS — …' }, name: 'Violet sentence', means: 'We are waiting for a supplier or the manufacturer.', match: '#sv-job-ball .sv-ball-third_party' },
        { look: { kind: 'chip', tone: 'muted', text: 'Repaired and collected' }, name: 'Grey sentence', means: 'The ticket is closed. This is the outcome the customer sees.', match: '#sv-job-ball .sv-ball-nobody' },
        { look: { kind: 'text', tone: 'warning', text: '2.1d in this stage · due soon' }, name: 'Time in this stage (amber)', means: 'Three quarters of the time this stage allows is used.', match: '#sv-job-ball .sv-job-idle.soon' },
        { look: { kind: 'text', tone: 'danger', text: '3.0d in this stage · late' }, name: 'Time in this stage (red)', means: 'The stage has run over its time, or the promised date has passed.', match: '#sv-job-ball .sv-job-idle.breach' },
        { look: { kind: 'btn', tone: 'brand', text: 'Start diagnosis →' }, name: 'Pink Next step button', means: 'The usual next move for this stage and ticket type. It is greyed with a reason beside it when you cannot press it.', match: '#sv-job-ball .sv2-next-main' },
        { look: { kind: 'chip', tone: 'violet', text: 'RM-… · At vendor' }, name: 'Part pill', means: 'A warranty part holds this ticket. Colour follows whose turn it is: teal us, amber customer, violet third party, grey nobody.', match: '#sv-job-ball .sv2-unit-pill, #sv-job-actions .sv2-unit-pill' },
        { look: { kind: 'text', tone: 'brand', text: '★ Amal' }, name: 'Amber star', means: 'The technician the customer asked for.', match: '#sv-job-modal .sv2-star' },
        { look: { kind: 'chip', tone: 'brand', text: 'you' }, name: '"you" beside a technician', means: 'The ticket is yours.', match: '#sv-job-actions .sv2-you' },
        { look: { kind: 'chip', tone: 'success', text: 'Paid' }, name: 'Quote and handover status tags', means: 'Waiting for the customer (amber), Approved or Paid (green), Partly approved (blue), Declined or Balance due (red).', match: '#sv-job-body .sv2-q-status' },
        { look: { kind: 'chip', tone: 'info', text: 'Main item' }, name: 'Item tags', means: '`Neo Tokyo` is our build (pink), `Bought elsewhere` is blue, `Not sure` is grey. **Main item** is the machine the ticket is about.', match: '#sv-job-body .sv2-src, #sv-job-body .sv2-tag' },
        { look: { kind: 'text', tone: 'warning', text: 'Our warranty ended 3 Mar' }, name: 'Warranty line on an item', means: 'For our builds: six months from handover. It says "In our warranty until …" or "Our warranty ended …".', match: '#sv-job-body .sv2-warranty' },
        { look: { kind: 'chip', tone: 'info', text: 'Stage' }, name: 'History tags on the Notes tab', means: 'Stage (teal), Note (blue), Claim / Assign / Release (pink), Offer and Field (amber), RMA (violet).', match: '#sv-job-body .sv2-ev-kind' },
        { look: { kind: 'bar', tone: 'success' }, name: 'Green edge on a history line', means: '"Customer can see this". A grey "Internal only" line is private to staff.', match: '#sv-job-body .sv-ev.shown, #sv-job-body .sv-ev-tag' },
        { look: { kind: 'text', tone: 'success', text: 'On file' }, name: 'Device password: On file', means: 'A password is saved. **Show** reveals it for 30 seconds and the view is written to the ticket.', match: '#sv-job-body .sv2-pw-on, #sv-job-body .sv2-pw-field' }
      ],
      tips: [
        'The header and buttons repaint by themselves when someone else changes the ticket. What you are typing is never wiped.',
        'A yellow bar at the top of Details says if someone moved or converted the ticket. Press **Reload the form** or **Refresh the move box**.',
        'A technician sees phone, address and password only once the ticket is assigned to them.'
      ],
      problems: [
        { q: '"Nothing to save."', a: 'You have not changed anything on Details.' },
        { q: '"That phone number does not look right — use the 10-digit mobile, or the full number with its country code."', a: 'Fix the phone. Other checks: name is required; "That email address does not look right."; "A pincode is six digits."; "Paste the full Google Maps link, starting with https://"; "An on-site ticket needs the site address, or at least the area."' },
        { q: '"Someone moved this ticket to <stage> while this box was open. Nothing was changed"', a: 'Press **Show where it is now** and choose again.' },
        { q: '"Say what happened — the customer sees this, and "Closed" on its own tells them nothing."', a: 'Choose an **Outcome** when moving to Ready or Closed.' },
        { q: '"Say who we are waiting on — that is the whole point of the chase list."', a: 'Type the supplier or vendor when moving to **Parts on order** or **At vendor**.' },
        { q: '"Choose the date we promise it for, or "Can\'t say yet"."', a: 'Pick Tomorrow, In 2 days, In 4 days, In a week, another day, or **Can\'t say yet**. "Can\'t say yet" asks again at the next step.' },
        { q: 'The ticket refuses to move because a warranty part holds it', a: 'A blue box offers **Open RM-…**, **Release the part from this ticket…** and **Replaced from stock…**. Releasing lets the customer have the machine back first.' }
      ],
      related: ['service.stages', 'service.assign', 'service.quote', 'service.handover', 'service.field', 'service.photos', 'service.summary', 'rma.new']
    },

    {
      id: 'service.stages',
      module: 'service',
      title: 'Stages and whose turn it is',
      summary: 'Every stage a ticket can be in, in order. Each one belongs to **the shop**, **the customer** or **a supplier**, so you always know who has to act.',
      who: 'Everyone. Moves are made by people with a Service role.',
      region: ['#sv-job-ball', '#sv2-movebox'],
      keywords: 'stage status step lifecycle logged received diagnosing quoted approved parts rma vendor bench verifying ready closed scheduled en route on site work done revisit remote session resolved',
      before: [
        'Three kinds of ticket have their own moves: **In-store**, **On-site** and **Remote**.',
        'Three stages — `RMA raised`, `At vendor` and `Back from vendor` — move by themselves with the warranty part. You never pick them by hand.'
      ],
      steps: [
        { t: '**In-store, in order:** `Logged — not in hand yet` (shop) → `Received at counter` (shop) → `Diagnosing` (shop) → `Quote sent — awaiting approval` (**customer**) → `Approved — queued for bench` (shop) → `Parts to order` (shop) → `Parts on order` (**supplier**) → `On the bench` (shop) → `Verifying / soak`, shown as **Testing** (shop) → `Ready for collection` (**customer**) → `Closed`.' },
        { t: '**Warranty part detour (in-store and on-site):** `RMA raised — not shipped yet` (shop) → `At vendor` (**supplier**) → `Back from vendor` (shop).' },
        { t: '**On-site:** `Logged` → `Visit scheduled` → `Technician en route` → `On site` (all shop) → `Work done — awaiting sign-off` (**customer**) → `Closed`. If it needs another trip: `Revisit needed` (shop). Quotes and parts use the same stages as in-store.' },
        { t: '**Remote:** `Logged` → `Remote session booked` → `In remote session` (shop) → `Resolved remotely — confirming` (**customer**) → `Closed`. A quote can come in between.' },
        { t: 'Use the **Next step** button for the usual move. For anything else open **Move this ticket on**: stages are grouped by step, **Step 1**, **Step 2**…', tip: 'Service is a loop, not a straight line. Diagnose, quote, bench, parts, bench again — any legal stage can be chosen.' },
        { t: '`Ready for collection` means the **shop is finished**, whatever the outcome. A machine that could not be repaired, or a declined quote, also waits here for collection.' },
        { t: '`Closed` means the machine has left the building. Always give an **Outcome**.' }
      ],
      signs: [
        { look: { kind: 'chip', tone: 'info', text: 'Shop' }, name: 'Teal: shop\'s turn', means: 'We have to act.', match: '.sv2-stage-chip.b-shop, #sv-job-body .sv2-unit-pill.b-shop' },
        { look: { kind: 'chip', tone: 'warning', text: 'Customer' }, name: 'Amber: customer\'s turn', means: 'We are waiting for the customer.', match: '.sv2-stage-chip.b-customer, #sv-job-body .sv2-unit-pill.b-customer' },
        { look: { kind: 'chip', tone: 'violet', text: 'Supplier' }, name: 'Violet: third party', means: 'A supplier or manufacturer has the next move.', match: '.sv2-stage-chip.b-third_party, #sv-job-body .sv2-unit-pill.b-third_party' },
        { look: { kind: 'chip', tone: 'muted', text: 'Closed' }, name: 'Grey: nobody', means: 'The ticket is finished.', match: '.sv2-stage-chip.b-nobody, #sv-job-body .sv2-unit-pill.b-nobody' },
        { look: { kind: 'dot', tone: 'brand', text: '1' }, name: 'Step-bar dots', means: 'Pink ✓ done, pink ring now, plain later. In-store steps: Received, Diagnosing, Quote, Repair, Testing, Ready, Collected.', match: '#sv-job-ball .sv2-steps' },
        { look: { kind: 'text', tone: 'muted', text: 'Not here yet' }, name: '"Not here yet"', means: 'An in-store ticket at `Logged`: the machine has not arrived.', match: '#sv-job-ball .sv2-step.is-now .sv2-step-l' }
      ],
      tips: [
        'Time allowed in a stage (in-store): Logged 1 day, Received 1, Diagnosing 2, Quote 3, Approved 2, Parts to order 1, Parts on order 7, At vendor 14, Back from vendor 1, On the bench 3, Testing 1, Ready 3. "Due soon" starts at three quarters of that; "late" at the full time.',
        'On-site: Logged and On site half a day, Work done 2, Revisit 1. Remote: Logged 4 hours, In session 3 hours, Resolved 1 day.',
        'A promised date that has passed makes a ticket late whatever its stage — a promise to a customer outranks the time budget.',
        'A booked visit is late 30 minutes after its start if the technician has not arrived. It is "due soon" from one hour before the start while the technician has not left.'
      ],
      problems: [
        { q: 'The stage I want is not in the **Move to** list', a: 'The list shows only the stages that make sense from here, and never the three warranty ones. Use **Another move…**, or release the part. While a QC test waits or runs, **Ready** and **Closed** are not offered: cancel the QC test or wait for its result.' },
        { q: '"This ticket follows its RMA part and moves on by itself when the part does."', a: 'Move the part in the RMA module, or release it from the ticket.' }
      ],
      related: ['service.board', 'service.ticket', 'service.quote', 'service.field', 'service.handover', 'rma.new']
    },

    {
      id: 'service.assign',
      module: 'service',
      title: 'Assigning a technician',
      summary: 'Nobody takes a ticket for themselves. The service desk or a lead picks the technician, and the ticket is theirs at once.',
      who: 'Anyone with a Service role can **Assign…** or **Move…**. A technician can hand back their own ticket with **Release…**; a lead can hand back anyone\'s.',
      anchors: [{ sel: '#sv-job-actions .sv2-act-who', place: 'after' }],
      region: ['#sv-job-actions', '#sv-root .sv2-queue', '#sv-root .sv2-needs'],
      keywords: 'assign technician move release hand back to assign queue requested suggest star',
      steps: [
        { t: 'Open **To assign**. **Asked for you** lists tickets where the customer asked for you by name. **No technician yet** is the rest, most urgent first. **Assigned — no visit time** is on-site jobs that still need a time.' },
        { t: 'Press **Assign…** on a card, or **Assign…** in the ticket panel\'s action row.' },
        { t: 'Choose the **Technician**. Each name shows how many tickets they have open and visits today.' },
        { t: 'Add a note if useful and press **Assign**. The technician has it straight away.' },
        { t: 'To move a ticket to someone else: press **Move…**, pick the new technician and say why. Both names go in the history.' },
        { t: 'To hand your own ticket back: **Release…**, write why, and press **Hand back**. It goes back to **To assign**.', tip: 'If a visit was booked, handing back cancels it. Tell the customer.' },
        { t: 'To record who the customer asked for: on **Details**, press **Suggest…** next to **Suggested technician**.' }
      ],
      signs: [
        { look: { kind: 'text', tone: 'warning', text: '★ Amal' }, name: 'Star', means: 'The technician the customer asked for.', match: '#sv-root .sv2-star, #sv-job-body .sv2-star' },
        { look: { kind: 'text', tone: 'muted', text: '4h waiting' }, name: 'Waiting time on a queue card', means: 'How long nobody has had it. It turns amber at 3 hours (`due soon`) and red at 4 hours (`late`). The card gets a red tint.', match: '#sv-root .sv2-qage, #sv-root .sv2-qcard.q-late' },
        { look: { kind: 'chip', tone: 'danger', text: 'Needs assigning' }, name: 'Needs assigning panel', means: 'Tickets that waited 4 hours or more with nobody. Assign each one. Only the desk and leads see it.', match: '#sv-root .sv2-needs' },
        { look: { kind: 'chip', tone: 'danger', text: 'No technician' }, name: 'No technician line', means: 'In the ticket panel: how long it has had nobody.', match: '#sv-job-actions .sv2-who.q' }
      ],
      problems: [
        { q: '"Pick a technician." / "They already have it."', a: 'Choose someone other than the current holder.' },
        { q: '"Nobody can take service tickets yet. Give technicians the Service Tech role in Settings → People."', a: 'Ask a lead to give people the Service Tech role.' },
        { q: '"You need a Service role to assign tickets."', a: 'Your account has no Service role. Ask a lead.' },
        { q: '"Say why you are handing it back — the next technician reads it."', a: 'Write a reason (up to 300 characters).' },
        { q: '"You are on the way or on site — ask a lead to hand it back."', a: 'A technician cannot release a ticket while travelling or on site. A lead can.' },
        { q: 'I cannot see the customer\'s phone number', a: 'A technician sees contact details only after the ticket is assigned to them, unless they made the ticket.' }
      ],
      related: ['service.board', 'service.ticket', 'service.field', 'care.desk']
    },

    {
      id: 'service.quote',
      module: 'service',
      title: 'Quotes and the customer\'s answer',
      summary: 'Send an itemised quote (prices include GST), then record what the customer said yes to. Approved lines drive the bill later.',
      who: 'Anyone with a Service role. Remote tickets use a simple one-amount quote sent on WhatsApp.',
      anchors: [{ sel: '#sv2-quote-sec .sv2-sec-title', place: 'append' }],
      region: ['#sv2-quote-sec'],
      keywords: 'quote price approve decline partly lines gst whatsapp answer revise diagnosis',
      before: ['The diagnosis written in plain words. Every quote says what is actually wrong.'],
      steps: [
        { t: 'On a `Diagnosing` ticket press **Send quote** (or **Send an itemised quote**).' },
        { t: 'Write the **Diagnosis — what is actually wrong**.' },
        { t: 'Fill the lines: **Kind** (Part, Labour or Other), the item, quantity and price each. The amount and the total fill in themselves. **+ Add line** for more, `×` to remove one.' },
        { t: 'Optionally add a note for the shop, and a promise date.' },
        { t: 'Leave **Open WhatsApp with the quote after saving** ticked, press **Send quote**, then press send in WhatsApp.' },
        { t: 'The ticket is now `Quote sent — awaiting approval`, the customer\'s turn.' },
        { t: 'When they reply press **Record the customer\'s answer**. Tick each line they agreed to, choose how they answered (`At the counter`, `On the phone`, `On WhatsApp`, `Other`), and press **Save the answer**.' },
        { t: 'Approved or partly approved: use **Approved — start repair**. Nothing ticked means declined: the ticket goes to `Ready for collection` with the outcome "Quote declined". **Extra work** quoted during a repair the customer already approved is different: a decline sends the ticket back to where it was, and the approved work goes on.', tip: 'Need to change prices? **Revise** makes a new version and the old one is kept under **Earlier quotes**. After an approval, **New quote** starts empty: it is for extra work. **Send on WhatsApp** shows only while a quote waits for an answer.' }
      ],
      signs: [
        { look: { kind: 'chip', tone: 'warning', text: 'Waiting for the customer' }, name: 'Waiting for the customer (amber)', means: 'The quote is sent and not answered.', match: '#sv2-quote-sec .sv2-q-status.is-sent' },
        { look: { kind: 'chip', tone: 'success', text: 'Approved' }, name: 'Approved (green)', means: 'The customer said yes to everything.', match: '#sv2-quote-sec .sv2-q-status.is-approved' },
        { look: { kind: 'chip', tone: 'info', text: 'Partly approved' }, name: 'Partly approved (blue)', means: 'Some lines approved. The approved total is shown.', match: '#sv2-quote-sec .sv2-q-status.is-partly_approved' },
        { look: { kind: 'chip', tone: 'danger', text: 'Declined' }, name: 'Declined (red)', means: 'The customer said no.', match: '#sv2-quote-sec .sv2-q-status.is-declined' },
        { look: { kind: 'icon', tone: 'success', text: '✓' }, name: 'Tick beside a quote line', means: 'The customer approved this line. A `✕` means it was not approved.', match: '#sv2-quote-sec .sv2-q-yes, #sv2-quote-sec .sv2-q-no' }
      ],
      problems: [
        { q: '"Write the diagnosis first — every quote says what is actually wrong."', a: 'Fill the diagnosis box (up to 4000 characters).' },
        { q: '"Add at least one line with a price." / "Line 2 needs a description."', a: 'Fix the line. Quantity is a whole number 1 to 99; price is ₹0 or more.' },
        { q: '"A quote can have up to 30 lines."', a: 'Combine lines.' },
        { q: '"Say how the customer answered."', a: 'Pick one of the four ways.' },
        { q: '"The promised date is in the past."', a: 'Choose a day from today on.' },
        { q: '"Someone moved this ticket to … while this was open. Close this and check it first."', a: 'Close the dialog and look at where the ticket is now.' },
        { q: '"WhatsApp cannot open that phone number."', a: 'Check the phone on **Details** — a 10-digit mobile or the full number with country code.' }
      ],
      related: ['service.ticket', 'service.stages', 'service.handover', 'care.tell', 'care.ask']
    },

    {
      id: 'service.field',
      module: 'service',
      title: 'On-site visits and remote sessions',
      summary: 'Book a time, then record the technician\'s movements with three buttons. The customer\'s page follows: on the way, with you, done.',
      who: 'Anyone with a Service role can book the time. **Left shop**, **Checked in** and **Checked out** are for the technician on the ticket, or a lead.',
      region: ['#sv-job-body .sv2-visits', '#sv-root .sv2-visits', '#sv-job-tabs [data-tab="visit"]'],
      keywords: 'visit on-site remote session book left shop checked in checked out customer absent revisit maps tool session id consent',
      steps: [
        { t: 'At intake choose `On-site` (address or area needed) or `Remote` (tool, session ID — never a password — and consent).' },
        { t: 'Open the **Visit** tab (**Session** for remote). Fill **Starts** and **Ends**, then press **Book this visit** or **Book this session**. The ticket moves to `Visit scheduled` or `Remote session booked`.', tip: 'A time that has passed is not accepted. For a revisit, the old visit time is cleared, so pick the new one.' },
        { t: 'Say yes to the WhatsApp prompt **Message customer** to send the time.' },
        { t: 'Technician, when leaving: **Left shop**. On arrival: **Checked in**. When finished: **Checked out ▾** and pick `Done`, `Revisit needed`, `Parts needed` or `Customer absent`.', tip: 'A note box above the buttons goes with the press. A press that failed can be pressed again; it is only recorded once.' },
        { t: 'After `Done` the ticket waits at `Work done — awaiting sign-off`. Confirm with the customer, then **Hand over and close**.' },
        { t: 'Remote: **Start the session**, then **Resolved**, then **Close and bill**.' },
        { t: 'Open **Visits** on the board to see today and tomorrow by technician, and **Open in Google Maps** on the Visit tab to navigate.' }
      ],
      signs: [
        { look: { kind: 'text', tone: 'danger', text: '10:00–11:30' }, name: 'Visit time in red', means: 'The visit started more than 30 minutes ago and the technician has not arrived.', match: '#sv-root .sv2-vtime.late' },
        { look: { kind: 'chip', tone: 'warning', text: 'time to leave' }, name: 'Amber "time to leave"', means: 'The visit starts within the hour and the technician has not left.', match: '#sv-root .sv2-visit .ops-soon, #sv-root .sv2-visit .sv2-soon' },
        { look: { kind: 'text', tone: 'warning', text: 'Earlier — still open' }, name: 'Earlier — still open', means: 'Visits from past days that were never finished. They stay on the list until closed or moved.', match: '#sv-root .sv2-day.warn' },
        { look: { kind: 'text', tone: 'muted', text: 'No time set' }, name: 'No time set', means: 'On-site tickets with a technician but no booked time. Press **Set the time**.', match: '#sv-root .sv2-qcol-notime' }
      ],
      problems: [
        { q: '"Pick the visit time." / "Pick the session time." / "That start time is not valid." / "It ends before it starts."', a: 'Fix the start and end.' },
        { q: '"A booked visit needs a time. To cancel it, release the ticket or move it on."', a: 'You cannot clear the time of a booked visit.' },
        { q: '"Not recorded: …"', a: 'The press did not save. Press the same button again.' },
        { q: '"The field buttons are for the technician on this ticket, or a lead."', a: 'Ask the technician or a lead to press them.' },
        { q: '"Recorded. The missed visit is cleared — call the customer to book another time."', a: 'You chose `Customer absent`. Call and book again.' }
      ],
      related: ['service.stages', 'service.assign', 'service.handover', 'care.tell']
    },

    {
      id: 'service.qc',
      module: 'service',
      title: 'Sending a repaired PC to QC',
      summary: 'For a customer who wants proof the repair worked. The bench PC runs a health check and a stability test, then the customer\'s own goals, and the result comes back to the ticket.',
      who: 'Anyone with a Service role can send. The testing is done by the QC team on the QC screen, **After service** tab.',
      region: ['#sv-job-ball .sv2-next'],
      keywords: 'qc quality check stability goals game fps work app test bench charge paid cancel after service',
      before: ['The ticket must be at **Testing** (`Verifying / soak`).', 'The customer\'s goals, if they have any: a game at their settings with a target FPS, or a job that has to work.'],
      steps: [
        { t: 'On a ticket at **Testing**, press **Send to QC…** next to **Mark ready**.' },
        { t: 'Add the customer\'s goals if they have them: **+ Game goal** (name, resolution and quality, target average FPS) or **+ Work goal** (the app, what has to work, optional minutes). Up to 6.' },
        { t: 'Write **In the customer\'s words** if useful.' },
        { t: 'Choose the **Stability test**: 15, 30 or 60 minutes.', tip: 'Use 30 or 60 when the fault was crashes or freezes.' },
        { t: 'Choose **Charge**: `Free` or `Paid`. If paid, enter the amount.' },
        { t: 'Press **Send to QC**. The ticket button now says `In QC — waiting for the bench`, then `In QC — being tested`.' },
        { t: 'To take it off the bench press **Cancel QC…**, add a reason, and press **Cancel QC**. The ticket stays at Testing.' },
        { t: 'When it comes back, the summary shows **QC passed** (green) or **QC did not pass** (red). If it did not pass the button reads **QC again…**. When it passed, press **Mark ready**.' }
      ],
      signs: [
        { look: { kind: 'chip', tone: 'info', text: 'In QC' }, name: 'Blue flag: In QC', means: 'The PC is waiting for the bench or being tested.', match: '#tk-page .tk-card-flags, #tk-page .tk-qc' },
        { look: { kind: 'chip', tone: 'success', text: 'QC passed' }, name: 'Green flag: QC passed', means: 'Every check and goal passed.', match: '#tk-page .tk-card-flags .tk-flag-green, #tk-page .tk-qc-goal.ok' },
        { look: { kind: 'chip', tone: 'danger', text: 'QC did not pass' }, name: 'Red flag: QC did not pass', means: 'Something failed. Read the goals list and fix it.', match: '#tk-page .tk-card-flags .tk-flag-red, #tk-page .tk-qc-goal.bad' },
        { look: { kind: 'btn', tone: 'muted', text: 'In QC — waiting for the bench' }, name: 'Greyed Next step', means: 'The button is off while the QC team has the PC.', match: '#sv-job-ball .sv2-next-main[disabled]' }
      ],
      problems: [
        { q: '"Name the game." / "Give the target average FPS for <game>."', a: 'Fill the game name and a target from 1 to 2000.' },
        { q: '"Name the app for the work goal." / "Say what has to work in <app>."', a: 'Complete the work goal. Time target is 1 to 600 minutes.' },
        { q: '"Enter what the QC test costs."', a: 'You chose Paid. Type the amount.' },
        { q: '"A QC test cannot cost more than ₹10,00,000."', a: 'Check the amount for an extra zero.' },
        { q: '"Up to 6 goals."', a: 'Remove a goal first.' }
      ],
      related: ['qc.after', 'service.ticket', 'service.stages', 'service.handover']
    },

    {
      id: 'service.handover',
      module: 'service',
      title: 'Ready, hand over, and the receipt',
      summary: 'When the shop is finished the ticket waits at **Ready for collection**. **Hand over** records the outcome, the bill and the payments, closes the ticket, and prints the A4 delivery receipt.',
      who: 'Anyone with a Service role.',
      anchors: [{ sel: '#sv2-handover-sec .sv2-sec-title', place: 'append' }],
      region: ['#sv2-handover-sec'],
      keywords: 'handover collect payment balance due receipt print pdf qr tracking link whatsapp message ready no charge outcome collected',
      before: ['The bill total including GST.', 'Who is collecting: the customer or someone else (their name).'],
      steps: [
        { t: 'Move the ticket to `Ready for collection` with **Mark ready** and choose the **Outcome**. Message the customer from **Message ▾** → `Ready to collect`. Use `Reminder to collect` later.' },
        { t: 'When they arrive press **Hand over**.' },
        { t: 'Check the **Outcome**. Edit **Work done — printed on the receipt**.' },
        { t: 'Check **Bill total incl. GST**. It comes from the approved quote, plus any QC test that was sent as **Paid** and has been run. The receipt lists that QC test as a line. Tick **No charge** for warranty, goodwill or a declined quote.' },
        { t: 'Under **Payments received now** enter the amount and how it was paid (`Cash`, `UPI`, `Card`, `Bank transfer`), plus a reference for UPI or card. **+ Split the payment** adds a row (up to 6).' },
        { t: 'Read the balance box. Green: `Paid in full`. Amber: balance due. Red: paid more than the bill.' },
        { t: 'Choose **Who is collecting it?**. For someone else write their name.' },
        { t: 'Leave **Print the delivery receipt** ticked. Tick **Save the receipt as a PDF** if the customer wants it digitally. Press **Hand over**.' },
        { t: 'Later, reprint from the closed ticket: **Print the receipt** or **Save the receipt as PDF**.', tip: 'A balance is allowed. It is noted on the ticket and printed on the receipt as `Balance due`.' },
        { t: 'A handed-over ticket stays closed: it cannot be moved back. If the customer brings the device back for more work, make a **new ticket**, so each visit keeps its own bill and payments.' }
      ],
      signs: [
        { look: { kind: 'chip', tone: 'success', text: 'Paid in full: ₹4,500.' }, name: 'Green balance box', means: 'Payments equal the bill.', match: '.sv2-bal.is-ok' },
        { look: { kind: 'chip', tone: 'warning', text: 'balance due ₹500' }, name: 'Amber balance box', means: 'Paid less than the bill. The balance is noted and printed.', match: '.sv2-bal.is-due' },
        { look: { kind: 'chip', tone: 'danger', text: 'more than the bill' }, name: 'Red balance box', means: 'The payments add up to more than the bill. It cannot be saved.', match: '.sv2-bal.is-over' },
        { look: { kind: 'chip', tone: 'danger', text: 'Balance due ₹500' }, name: 'Balance due tag on the closed ticket', means: 'Still owed. A green `Paid` tag means settled.', match: '#sv2-handover-sec .sv2-q-status' },
        { look: { kind: 'icon', tone: 'ink', text: '▦' }, name: 'QR code on the receipt', means: 'Scan to follow the ticket online. It appears only once the customer website is live; the open-it note says to use the last 4 digits of the phone number.', match: '#sv-receipt-sheet svg' }
      ],
      tips: [
        'The customer opens their ticket with the **code** and the **last 4 digits of their phone number**. **Copy tracking link** (action row) copies the link.',
        'WhatsApp opens with the message ready. **You** press send; the app never sends for you.',
        'The receipt carries the repair warranty: 30 days on the work and parts, for the same fault. Physical, liquid or electrical damage is not covered.'
      ],
      problems: [
        { q: '"Say what happened — the customer sees this…"', a: 'Choose an Outcome.' },
        { q: '"Give the bill total incl. GST — or tick "No charge"."', a: 'Type the bill or tick **No charge**.' },
        { q: '"Payment 1 needs an amount above ₹0." / "Say how payment 1 was made."', a: 'Complete or remove the empty payment row.' },
        { q: '"The payments add up to more than the bill."', a: 'Lower a payment, or raise the bill if that is right.' },
        { q: '"Write the name of the person collecting it."', a: 'Type who is collecting.' },
        { q: '"A handover takes up to 6 payments."', a: 'Combine payments.' },
        { q: '"Printing is not available on this machine."', a: 'Use another PC with a printer, or **Save the receipt as PDF**.' },
        { q: '"Could not save the PDF" / "Could not open the print dialog."', a: 'Try again. If it still fails tell a lead.' }
      ],
      related: ['service.quote', 'service.ticket', 'service.stages', 'care.tell', 'acct.history']
    },

    {
      id: 'service.summary',
      module: 'service',
      title: 'The ticket summary page',
      summary: 'Click any card and a read-only page opens first: where the ticket is, the problem, the flags, and the notes. Press **Edit** to change anything.',
      who: 'Anyone with a Service role. Writing notes and answering customer questions are the only things you can do here.',
      anchors: [{ sel: '#tk-page #tk-title', place: 'append' }],
      region: ['#tk-page'],
      keywords: 'summary read-only page flags notes customer questions history tracking link edit device parts',
      steps: [
        { t: 'Click a card. The page shows the code, type and category, the customer, and the device and phone.' },
        { t: 'Read the status block: **whose turn it is**, the step bar, and the facts strip — technician, when it came in, time in this step, **Promised for**, and the bill or quote.' },
        { t: 'Read the **Flags** on the right. Then the **Customer** box: last told, next update, and any question to answer.' },
        { t: 'Answer a question: type in **Your answer**, press **Answer**.' },
        { t: 'Add a note in **Add a note for the team…**. Tick **The customer can see this note** only if they should read it. The camera button adds photos to the note.' },
        { t: 'Use **Tracking link** to copy the customer\'s link, **Customer history** for everything this customer has had, and **Edit** to open the full ticket panel.' },
        { t: 'Close with `×` or `Esc`.' }
      ],
      signs: [
        { look: { kind: 'chip', tone: 'danger', text: 'Late at this step' }, name: 'Red flag', means: 'Urgent or High priority, late at this step, a promise date passed, QC did not pass.', match: '#tk-page .tk-flag-red, #tk-page .tk-card-flags.is-loud' },
        { look: { kind: 'chip', tone: 'warning', text: 'Quote waiting for the customer' }, name: 'Amber flag', means: 'Needs attention: a promise coming up, customer data, a device that does not power on, a quote waiting, a balance not paid.', match: '#tk-page .tk-flag-amber' },
        { look: { kind: 'chip', tone: 'info', text: 'Device password on file' }, name: 'Blue flag', means: 'For your information: waiting on warranty parts, a device password saved, or the PC is in QC.', match: '#tk-page .tk-flag-blue' },
        { look: { kind: 'chip', tone: 'success', text: 'QC passed' }, name: 'Green flag', means: 'Good news: QC passed.', match: '#tk-page .tk-flag-green' },
        { look: { kind: 'text', tone: 'danger', text: 'Past the promised date' }, name: '"Promised for" cell', means: 'Red: the promised date has passed. Amber: under a day left. Green: ready for the customer.', match: '#tk-page .tk-glance' },
        { look: { kind: 'chip', tone: 'brand', text: 'Customer asks' }, name: 'Pink "Customer asks"', means: 'A question is waiting for an answer.', match: '#tk-page .cb-chip.ask, #tk-page .cb-q.wait' },
        { look: { kind: 'chip', tone: 'info', text: 'High priority' }, name: 'Priority chip beside the code', means: 'Shown only when the priority is not Normal.', match: '#tk-page .tk-chip' }
      ],
      problems: [
        { q: '"Could not send the answer"', a: 'Check the internet and try **Answer** again. What you typed is put back in the box.' },
        { q: 'I cannot change something', a: 'This page is read-only. Press **Edit**.' }
      ],
      related: ['service.ticket', 'service.board', 'service.photos', 'care.ask', 'care.tell']
    },

    {
      id: 'service.website',
      module: 'service',
      title: 'Tickets customers raise on the website',
      summary: 'A customer can ask for a repair or a warranty claim on service.neotokyo.in. It lands here as an ordinary ticket with the **Website** tag. **Call them first**, then carry on as usual.',
      who: 'Anyone with a role in that module can answer one. The notice and the **WhatsApp** button are for the desk and the leads.',
      anchors: [{ sel: '.web-strip .web-strip-t b', place: 'append', small: true }],
      region: ['.web-strip', '.web-tag'],
      keywords: 'website online request form customer raised ticket claim confirm fake spam not real globe notice service.neotokyo.in',
      before: [
        'Nobody checked the form when it was sent: the name, the number and the fault are what the customer typed. That is why the first step is a call.',
        'The customer already has their ticket code and can follow it on the website.'
      ],
      steps: [
        { t: 'When one arrives, a notice at the top right says **New from the website**. Press **Open**. After you sign in, one notice tells you about the ones that came while the app was closed.' },
        { t: 'Or find it on the board: the card has a pink edge and a **Website** tag. Repairs are in **Service**, warranty claims are in **RMA** (press the `Website` filter there).' },
        { t: 'Read what they wrote. **Sent from the website** shows their photos and, for a visit, where they are and when it suits them. On a claim, **Arrival notes** says if the part comes by courier or by hand.' },
        { t: 'Call them, or press **WhatsApp** for a ready message with their ticket code.', tip: 'Sending a part by courier? They need our address from you.' },
        { t: 'Spoken to them? Press **I\'ve confirmed it**. The tag goes away and their page says who confirmed it.' },
        { t: 'Press **Edit** to correct anything, set the **priority** and pick a technician. Website tickets always start at Normal.' },
        { t: 'If it is a joke, a wrong number or a repeat, press **Not a real request** and then **Close the ticket**.' }
      ],
      signs: [
        { look: { kind: 'chip', tone: 'brand', text: 'Website' }, name: 'Pink "Website" tag', means: 'The customer raised it on the website and nobody has confirmed it yet. It goes away when you confirm it or start the work.', match: '.web-tag' }
      ],
      tips: ['Marking the item as received also clears the tag: the customer is standing in front of you.', 'One phone number can send 3 requests a day.'],
      problems: [
        { q: '"… already answered this request"', a: 'Someone else pressed a button first. The ticket now shows how they left it.' },
        { q: 'I pressed "Not a real request" by mistake', a: 'A Service ticket can go back: open it, press **Edit** and use **Move this ticket on**. A closed RMA cannot be opened again: make a new one with **+ New RMA** and give the customer the new code.' },
        { q: 'There is no photo', a: 'Photos are optional on the form, and they arrive a few seconds after the ticket. Close the page and open it again.' }
      ],
      related: ['service.board', 'service.summary', 'rma.board', 'service.assign']
    },

    {
      id: 'service.delete',
      module: 'service',
      title: 'Deleting a ticket (with a reason)',
      summary: 'For a ticket made by mistake: entered twice, wrong customer, a test. It is not lost — the owner can put it back.',
      who: 'Only the owner and the people the owner named. For everyone else the button does not appear.',
      anchors: [{ sel: '#sv2-delete', place: 'append', small: true }],
      region: ['#sv2-delete'],
      keywords: 'delete remove ticket reason restore history deleted owner mistake duplicate',
      steps: [
        { t: 'Open the ticket, choose the **Details** tab and scroll to the bottom. Press **Delete this ticket**.' },
        { t: 'Read the red warnings. They tell you if a technician is on the way, if the PC is being tested, if a device password is saved, or if money was paid.' },
        { t: 'Write **why it is deleted**. People other than the owner must write at least 5 characters.' },
        { t: 'Press **Delete the ticket**. It leaves every screen and its tracking link stops working.' },
        { t: 'To put it back: the owner opens **History → Deleted** and presses **Restore** beside the ticket.' }
      ],
      signs: [
        { look: { kind: 'btn', tone: 'danger', text: 'Delete this ticket' }, name: 'Delete this ticket', means: 'Appears only for people allowed to delete. The note under it says what will be asked.', match: '#sv2-delete button' },
        { look: { kind: 'chip', tone: 'warning', text: 'A technician is on the way…' }, name: 'Amber warnings in the dialog', means: 'Things you will lose or disturb by deleting.', match: '.sb-warn' }
      ],
      tips: ['Everything goes with it: items, photos, quotes, payments and history. The owner sees who deleted it and why.', 'Deleting a photo is separate, and only leads can do it.'],
      problems: [
        { q: '"Write why this ticket is deleted."', a: 'Type a reason of at least 5 characters.' },
        { q: 'There is no Delete button', a: 'Your account is not on the owner\'s list. Ask the owner.' }
      ],
      related: ['service.ticket', 'acct.history', 'rma.new']
    }
  ]);
})();
