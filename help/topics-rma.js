/* Help guides: the RMA module (rma.js, rma.css, serial-box.js, serial-history.js, customer-history.js, ticket-delete.js). */
(function () {
  'use strict';
  if (!window.NeoHelp) return;

  NeoHelp.addMany([
    {
      id: 'rma.board',
      module: 'rma',
      title: 'The RMA screen',
      summary: "Every part that is on a warranty claim, in one place. Use the board to see who has the next move, **Ship to vendor** to send parts off, and **Centres & brands** to see where each brand goes.",
      who: "Anyone with an RMA role (desk, tech or lead). Leads (rank 3 and up) have it in every module. Creating RMAs and every change needs at least desk. **Claim** needs tech. Waiving a fee needs lead.",
      screen: 'rma-screen',
      anchors: [{ sel: '#rma-screen > .navbar', place: 'append', big: true }],
      region: ['#rma-screen .navbar', '#rma-toolbar', '#rma-root'],
      keywords: 'rma warranty claim board parts vendor late tiles columns search source',
      before: [
        "One card is one physical part, with its own `RM` code. Parts that arrived in the same box share the sender and the courier details, but each one has its own clock.",
        "The screen refreshes itself. You never need a refresh button, and what you are typing is never wiped by a refresh."
      ],
      steps: [
        { t: "Open **RMA** on the left supertab. The small counter at the top says how many parts are open and how many are late." },
        { t: "Pick a view: **Board**, **Ship to vendor** or **Centres & brands**." },
        { t: "Narrow the board with the source pills: `All`, `From tickets`, `Walk-in`, `Courier`, `Website`, `Stock`. The tiles follow these pills.", tip: "Parts our technician pulled on a site visit sit under `From tickets`. The number on `Website` is how many open claims customers raised online." },
        { t: "Find one part with the search box. It matches the RM code, customer, sender, brand, model, serial, AWB, vendor and linked ticket code. Four or more digits match a phone number." },
        { t: "Read the five columns left to right: **Just in**, **On us**, **On the customer**, **On a third party**, **Closed today**. Each card is sorted so the most urgent one is on top." },
        { t: "Click a card. The read-only summary opens first. Press **Edit** there to open the part panel." },
        { t: "**+ New RMA** logs new parts. **Log courier arrival** books in a box that was expected. **History** (the clock button) lists finished work." }
      ],
      signs: [
        { look: { kind: 'text', tone: 'ink', text: '12 open · 2 late' }, name: 'Counter at the top', means: "How many parts are not closed, and how many of them are late. The whole counter turns red when at least one is late.", match: '#rma-stat' },
        { look: { kind: 'chip', tone: 'danger', text: '12 open · 2 late' }, name: 'Red counter', means: "At least one part is late. Open the board and look for red cards.", match: '#rma-stat.has-breach' },
        { look: { kind: 'btn', tone: 'brand', text: 'Board' }, name: 'View switch (highlighted button)', means: "The highlighted button is the view you are in. `Ship to vendor` also shows a small number: how many parts are in **Ready to ship to vendor**.", match: '#rma-toolbar .rma-seg-btn, #rma-ship-n' },
        { look: { kind: 'chip', tone: 'brand', text: 'Courier' }, name: 'Source pill', means: "Shows only parts that came that way. The highlighted pill is the one in use.", match: '#rma-toolbar .rma-src-chip' },
        { look: { kind: 'btn', tone: 'ink', text: 'History' }, name: 'History button (clock icon)', means: "Opens the list of finished warranty work.", match: '#rma-toolbar [data-history="rma"]' },
        { look: { kind: 'icon', tone: 'ink', text: '▭' }, name: 'Part icon on a card', means: "The kind of part, drawn as a small outline: graphics card, motherboard, processor, RAM, SSD, hard drive, power supply, cooler, monitor, peripheral, laptop, PC, or an open box for Other. Hover it to read the name.", match: '.rma-kind' },
        { look: { kind: 'text', tone: 'ink', text: '3d' }, name: 'Time in this stage (top right of a card)', means: "How long the part has been in its current stage, for example `5h` or `3d`. It turns amber and then red with the card.", match: '.rma-idle' },
        { look: { kind: 'bar', tone: 'warning' }, name: 'Amber left edge on a card', means: "Getting late: the part has used 75% or more of the time its stage allows.", match: '.rma-card.risk-soon' },
        { look: { kind: 'bar', tone: 'danger' }, name: 'Red left edge and pink tint on a card', means: "Late: the part has used all the time its stage allows. A red `late` tag sits next to the stage name.", match: '.rma-card.risk-breached' },
        { look: { kind: 'chip', tone: 'danger', text: 'late' }, name: 'Red late tag', means: "Past its time. Colour is never the only signal, so the word is always there.", match: '.rma-card .ops-late, .rma-u-head .ops-late' },
        { look: { kind: 'chip', tone: 'info', text: 'NSV-123' }, name: 'Blue ticket pill', means: "This part is linked to a service ticket. **holds ticket** in bold means the ticket is waiting for this part.", match: '.rma-pill-ticket' },
        { look: { kind: 'chip', tone: 'warning', text: 'Fee ₹500 · quoted' }, name: 'Amber fee pill', means: "A handling fee was quoted but the customer has not accepted it yet.", match: '.rma-fee-quoted' },
        { look: { kind: 'chip', tone: 'danger', text: 'Fee ₹500 · to collect' }, name: 'Red fee pill', means: "The customer accepted the fee but has not paid it yet.", match: '.rma-fee-accepted' },
        { look: { kind: 'chip', tone: 'success', text: 'Fee paid' }, name: 'Green fee pill', means: "The fee is paid.", match: '.rma-fee-paid' },
        { look: { kind: 'chip', tone: 'muted', text: 'Fee waived' }, name: 'Grey fee pill', means: "A lead waived the fee.", match: '.rma-fee-waived' },
        { look: { kind: 'text', tone: 'ink', text: 'ASUS · 6d of 14d' }, name: 'Vendor line on a card', means: "For a part at a vendor: the vendor, the days it has been there, and how many days that vendor usually takes. A red `late` tag appears once the expected-back date has passed.", match: '.rma-card-line' },
        { look: { kind: 'text', tone: 'ink', text: '3' }, name: 'Number on a column heading', means: "How many cards are in that column.", match: '.rma-col .sv-col-count' },
        { look: { kind: 'chip', tone: 'danger', text: '3' }, name: 'Red number on a column heading', means: "At least one card in that column is late.", match: '.rma-col .sv-col-count.has-breach' },
        { look: { kind: 'bar', tone: '#0D9488' }, name: 'Tile: To test', means: "Parts in **Received** or **Testing**. Teal bar.", match: '.rma-kpis .ops-kpi-shop' },
        { look: { kind: 'bar', tone: 'warning' }, name: 'Tile: Waiting on customer', means: "Parts waiting for documents, approval or a decision, plus parts ready for the customer to collect. Amber bar. The tile **Fees to collect** has the same colour.", match: '.rma-kpis .ops-kpi-customer' },
        { look: { kind: 'bar', tone: 'brand' }, name: 'Tile: Ready to ship', means: "Parts in **Ready to ship to vendor**. Pink bar.", match: '.rma-kpis .ops-kpi-queue' },
        { look: { kind: 'bar', tone: 'violet' }, name: 'Tile: At vendors', means: "Parts with a manufacturer. Purple bar. When some are past their expected-back date the bar turns red and the tile says how many are late.", match: '.rma-kpis .ops-kpi-vendor' },
        { look: { kind: 'bar', tone: 'danger' }, name: 'Red tile: At vendors, late', means: "At least one part at a vendor is past the expected-back date. Time to chase.", match: '.rma-kpis .ops-kpi-late' },
        { look: { kind: 'bar', tone: 'success' }, name: 'Tile: Closed today', means: "Parts closed since midnight. Green bar. A dimmed number means zero.", match: '.rma-kpis .ops-kpi-ready' },
        { look: { kind: 'text', tone: 'muted', text: '0' }, name: 'Faded number on a tile', means: "Nothing counted there.", match: '.rma-kpis .ops-kpi.zero' }
      ],
      tips: [
        "The tiles are for counting, not for clicking. They ignore the search box on purpose.",
        "**Closed today** empties overnight. Find older closed parts under **History**.",
        "A red box at the top of the screen with **Try again** means the parts could not load. Press it once the internet is back."
      ],
      problems: [
        { q: 'A red message says a file is "out of date" or "not loaded"', a: "This PC's copy of the app is older than the screen. Update the app, then open RMA again." },
        { q: "I can't see + New RMA", a: "It only shows for people with at least the desk role in RMA. Ask a lead." },
        { q: "The part I want is not on the board", a: "Closed parts leave the board at midnight. Search in **History**, or use the customer's history (see the guide on looking things up)." }
      ],
      related: ['rma.new', 'rma.part', 'rma.stages', 'rma.vendor', 'service.website', 'care.desk']
    },

    {
      id: 'rma.new',
      module: 'rma',
      title: 'Logging a part (New RMA)',
      summary: "One form logs one or more parts that came in together. Start with the person, because the phone number finds the customer for you.",
      who: "Anyone with the desk role in RMA or higher. One RMA holds up to 20 parts.",
      anchors: [{ sel: '#rma-in-close', place: 'before', small: true }],
      region: ['#rma-intake-modal', '#rma-intake-root'],
      keywords: 'new rma log part walk-in courier box stock phone lookup customer first create drive data fee',
      before: [
        "The customer's phone number (10 digits, or with the country code). It is how they track the claim.",
        "A photo of the serial number label, if you can. New parts need one before they can go to a service centre (see the serial guide).",
        "For an SSD or hard drive: tell the customer first that the data on it will be lost."
      ],
      steps: [
        { t: "Press **+ New RMA** at the top of the RMA screen." },
        { t: "Under **What came in?** pick **Walk-in part**, **Courier box** or **Shop stock**." },
        { t: "Pick who brought it: `Customer`, `Third-party technician` or `Our technician`. Type their **Name** and **Phone**." },
        { t: "Watch the line under the phone. It looks the number up and fills the name for a known customer. It lists their open RMAs and tickets, with **Open** and **Customer history** links.", tip: "If the part just came out of a machine we are repairing, send it from that ticket's Items tab instead, so the ticket follows the part." },
        { t: "If the sender is not the customer, say **Who gave it to** the QC lead, and when. See the handover guide." },
        { t: "Courier box only: choose `Box arrived now` or `Expected — not here yet`, then type the **Courier** and **AWB / tracking no.** Add unboxing photos if the box is here." },
        { t: "Under **How does it go back** you can leave `Decide later`. It is asked again when the part is back." },
        { t: "In **Part 1**: choose **What is it**, type **Brand** and **Model**. Press **Read from a photo** for the serial, or type it. Describe the **Fault** and say **Who found the fault**." },
        { t: "SSD or hard drive: read the red notice to the customer, then tick `The customer has been told`." },
        { t: "Pick **Where was it bought**: `Neo Tokyo`, `Bought elsewhere` or `Not sure`. For `Bought elsewhere` check the **Handling fee**." },
        { t: "Add photos of the part. Press **+ Add part** for each extra part from the same box." },
        { t: "Press **Create RMA**. If there are no photos, you are asked to confirm **Accept without photos**." },
        { t: "Write the RM code on the part, or use **Print label**, **Copy code** or **Message on WhatsApp**. **New RMA** starts another one. **Done** closes the form." }
      ],
      signs: [
        { look: { kind: 'btn', tone: 'brand', text: 'Walk-in part' }, name: 'Source cards', means: "The pink-outlined card is what you chose: Walk-in part, Courier box or Shop stock. Shop stock hides the sender and purchase questions.", match: '#rma-intake-root .rma-src-card' },
        { look: { kind: 'text', tone: 'success', text: 'Known customer: Anu' }, name: 'Known customer line', means: "The phone number is already on file. The name was filled in for you.", match: '#rma-in-lookup .rma-in-found' },
        { look: { kind: 'text', tone: 'warning', text: 'Open RMAs for this number' }, name: 'Warning box: open RMAs', means: "This number already has open parts. Check whether you are logging the same one twice. **Open** takes you to it.", match: '#rma-in-lookup .rma-in-warn' },
        { look: { kind: 'text', tone: 'info', text: 'Open service tickets' }, name: 'Blue box: open service tickets', means: "This number has repairs in the shop. If the part came out of that machine, send it from the ticket instead.", match: '#rma-in-lookup .rma-in-warn.is-info' },
        { look: { kind: 'text', tone: 'danger', text: 'Tell the customer:' }, name: 'Red notice on a drive', means: "Say aloud that the data will be lost and Neo Tokyo is not responsible. Then tick the box. You cannot create the RMA without it.", match: '#rma-intake-root .rma-in-datawarn' },
        { look: { kind: 'text', tone: 'success', text: 'Confirmed: read from the barcode.' }, name: 'Green line under Serial number', means: "The serial was confirmed in the photo box and the photo is added to the part.", match: '#rma-intake-root .rma-in-snok' },
        { look: { kind: 'chip', tone: 'success', text: 'Linked to build' }, name: 'Green build link note', means: "The serial matches one of our builds and you linked it. Where bought is set to Neo Tokyo.", match: '#rma-intake-root .rma-build-hint.is-linked' },
        { look: { kind: 'text', tone: 'ink', text: 'Tracking updates go to: …' }, name: 'Tracking line', means: "Who will get the tracking updates: the end customer if you typed their phone, otherwise the sender. Our own technician never gets them: for a part he brought in, type the customer in **End customer phone**. If it says nobody yet, add a phone.", match: '#rma-intake-root .rma-in-track' }
      ],
      tips: [
        "Your typing is safe. If saving fails, the form says why and keeps everything.",
        "Press **+ New RMA** again while a form is open and your half-finished form stays. Nothing is thrown away.",
        "Pressing Enter inside a box never submits the form, so a barcode scanner is safe to use.",
        "Expected box? Parts start at `Expected — not in hand`. The button then reads **Log expected box**."
      ],
      problems: [
        { q: '"Enter the sender\'s mobile number…"', a: "Type a valid mobile number. It is not needed when the sender is **Our technician**: then type the customer's phone in **End customer phone**, or the part is linked to its service ticket and its customer gets the updates." },
        { q: '"Part 1: tell the customer the data on the drive will be lost…"', a: "Tick `The customer has been told` on that part. Only do it after you really told them." },
        { q: '"The handling fee should be more than ₹0"', a: "A zero fee is a waiver. Enter the real amount, or leave the fee for a lead to waive later." },
        { q: '"Could not create the RMA… Everything you typed is still here."', a: "Check the internet and press **Create RMA** again. It cannot create a duplicate." },
        { q: 'Some photos did not upload', a: "The done screen lists them with **Retry**. If you already closed the form, add them from the part's **Photos** tab." }
      ],
      related: ['rma.serial', 'rma.handover', 'rma.lookup', 'rma.fee', 'rma.board']
    },

    {
      id: 'rma.serial',
      module: 'rma',
      title: 'The serial number photo',
      summary: "Take or choose a clear photo of the serial label. The app reads the serial from it, and you confirm it. Nothing leaves this PC.",
      who: "Anyone with the desk role in RMA or higher can add or change it. A second person can cross-check it.",
      anchors: [{ sel: '#rma-u-serial .rma-sec-title', place: 'append', small: true }],
      region: ['#rma-u-serial', '.ops-dialog-card.sb-dialog'],
      keywords: 'serial number photo ocr barcode webcam read confirm cross-check type twice no serial old rma exempt',
      before: [
        "A sharp photo, close to the label, with the serial in the middle. Include the barcode if there is one.",
        "New parts need this before they can go to a service centre. **Old RMAs are exempt.** They were made before the rule and show `No serial photo needed`. You can still press **Add one anyway**."
      ],
      steps: [
        { t: "In **New RMA** press **Read from a photo** beside the serial. On an existing part press **Add the serial photo** on its **Details** tab (or in the **Next step** line)." },
        { t: "Add the photo: **Choose a photo**, drop it on the box, paste it, or press **Use the webcam**." },
        { t: "Webcam: hold the label close. A barcode is picked up by itself and the photo is taken for you. Otherwise press **Take the photo**." },
        { t: "Read the serial shown on the right. A barcode reading is trusted. For printed text, compare it with the part letter by letter, then tick the box." },
        { t: "Wrong or missing? Pick another serial under `Not this one`, press **Turn** if the photo is sideways, or drag a box around the serial on the photo." },
        { t: "Still not right? Press **Type it myself** and type the serial twice, reading the part each time. Both must match." },
        { t: "No serial at all? Press **There is no serial number on it** and write why (at least 4 letters)." },
        { t: "Press **Save the serial number**. The photo is stored with the part." },
        { t: "Later, another person can press **Cross-check**, read the serial off the part and type it. They are never shown the saved one." }
      ],
      signs: [
        { look: { kind: 'text', tone: 'brand', text: 'A clear photo of the serial number is needed' }, name: 'Pink card on Details', means: "The rule applies to this part and nothing is confirmed yet. It cannot go to the centre until you add the photo.", match: '#rma-u-serial .sb-card.is-need' },
        { look: { kind: 'text', tone: 'success', text: 'SN12345' }, name: 'Green card with the serial', means: "The serial is confirmed. It says how: read from the barcode, read from the print, or typed twice by hand, and by whom.", match: '#rma-u-serial .sb-card.is-ok' },
        { look: { kind: 'chip', tone: 'success', text: 'Cross-checked by Anu' }, name: 'Green pill: cross-checked', means: "A second person typed the same serial from the part.", match: '#rma-u-serial .sb-tag.ok' },
        { look: { kind: 'chip', tone: 'muted', text: 'Not cross-checked' }, name: 'Grey pill: not cross-checked', means: "Nobody has double-checked it yet. The person who confirmed it cannot be the one to cross-check.", match: '#rma-u-serial .sb-tag:not(.ok)' },
        { look: { kind: 'text', tone: 'muted', text: 'No serial photo needed' }, name: 'Plain card: old part', means: "This part was made before the rule, so it can move on without a photo.", match: '#rma-u-serial .sb-card:not(.is-need):not(.is-ok)' },
        { look: { kind: 'bar', tone: 'success' }, name: 'Green result card', means: "The serial was read from a barcode.", match: '#sb .sb-got.barcode' },
        { look: { kind: 'bar', tone: 'warning' }, name: 'Amber result card', means: "The serial was read from printed text. Compare it with the part and tick the box.", match: '#sb .sb-got.text' },
        { look: { kind: 'text', tone: 'warning', text: '0' }, name: 'Highlighted letter in the serial', means: "This character could be read two ways (O and 0, I and 1, S and 5, B and 8). Check it on the part.", match: '#sb .sb-sn mark' },
        { look: { kind: 'ring', tone: 'success' }, name: 'Thick green box on the photo', means: "This is the serial that was chosen.", match: '#sb-canvas' },
        { look: { kind: 'ring', tone: 'brand' }, name: 'Pink dashed box on the photo', means: "The area you dragged to mark the serial. The app reads only that part.", match: '#sb-canvas' },
        { look: { kind: 'text', tone: 'danger', text: 'The two are not the same' }, name: 'Red line when typing twice', means: "The two typed serials differ. It names the characters to look at.", match: '#sb .sb-warn' },
        { look: { kind: 'text', tone: 'success', text: 'Both are the same.' }, name: 'Green line when typing twice', means: "Your two entries match. If it also says the photo shows it too, even better.", match: '#sb .sb-good' }
      ],
      tips: [
        "A good photo: close to the label, sharp (tap to focus, hold still), no flash glare (tilt a little), barcode included.",
        "The app warns you about a small photo (under 700 px wide), a blurry one, a dark one, or glare. Do what the tip says and take it again.",
        "A barcode scanner types the serial and presses Enter. It fills the box and never saves by accident."
      ],
      problems: [
        { q: '"This photo is in iPhone HEIC format…"', a: "Send the photo as JPG, or use the webcam." },
        { q: '"No serial number was found in this photo."', a: "Drag a box around the serial, take a closer photo, or type it yourself." },
        { q: '"Compare it with the part, then tick the box."', a: "Printed text can be misread. Look at the part, then tick `I compared it with the part`." },
        { q: '"The camera is blocked for this app in Windows settings."', a: "Allow the camera for this app in Windows settings, or choose a photo file." },
        { q: '"That is not what is on record."', a: "Read both again. If the one you read is right, use **Change** to correct the saved serial." }
      ],
      related: ['rma.new', 'rma.part', 'rma.lookup']
    },

    {
      id: 'rma.part',
      module: 'rma',
      title: 'Working on one part (the part panel)',
      summary: "Everything about one part: where it stands on the eight steps, what is blocking it, the next button to press, and tabs for details, photos, history and the ticket.",
      who: "Anyone with an RMA role can read it. Desk and above can change things. A closed part is locked.",
      anchors: [{ sel: '#rma-unit-close', place: 'before', small: true }],
      region: ['#rma-unit-modal'],
      keywords: 'part panel steps next step gates details photos history ticket move claim whatsapp label stopping',
      before: [
        "Open a part from the board. The summary shows first, then **Edit** opens this panel.",
        "If you have typed something, closing or opening another part asks before it throws your work away."
      ],
      steps: [
        { t: "Read the coloured sentence at the top. It says what the part is waiting for. Beside it is how long it has been in this stage." },
        { t: "Look at the step bar. A tick means done, a ring with a number is where it is now, a cross means the claim stopped there." },
        { t: "Read the amber box under the bar (if there is one). It lists what must be done before the next move." },
        { t: "Press the pink button after **Next step**. Other options come after the word `or`." },
        { t: "Record each step in the dialog it opens (check, verify, submitted, accepted, ready). Afterwards press **Tell the customer on WhatsApp** if you like." },
        { t: "Open **Details** to correct anything, then press **Save changes**." },
        { t: "Use **Photos** to upload with **Upload**. **History** shows the timeline and lets you add a note. **Ticket** (only for linked parts) shows the repair and the other parts on it." },
        { t: "For a move that has no button, use **Move this part on** on the Details tab: pick the stage, write a note, press **Move**." }
      ],
      signs: [
        { look: { kind: 'chip', tone: 'success', text: 'Your part is with us' }, name: 'Teal status sentence', means: "Our move. The shop has the next step.", match: '#rma-u-head .sv-ball-shop' },
        { look: { kind: 'chip', tone: 'warning', text: 'Waiting for you' }, name: 'Amber status sentence', means: "The customer has the next move: documents, a decision, or collecting the part.", match: '#rma-u-head .sv-ball-customer' },
        { look: { kind: 'chip', tone: 'violet', text: 'With the manufacturer' }, name: 'Purple status sentence', means: "A vendor or courier has the part.", match: '#rma-u-head .sv-ball-third_party' },
        { look: { kind: 'chip', tone: 'muted', text: 'Closed' }, name: 'Grey status sentence', means: "Nobody. The part is finished.", match: '#rma-u-head .sv-ball-nobody' },
        { look: { kind: 'text', tone: 'warning', text: '3d in this stage' }, name: 'Amber time in this stage', means: "75% or more of the time the stage allows.", match: '#rma-u-head .sv-job-idle.soon' },
        { look: { kind: 'text', tone: 'danger', text: '5d in this stage · late' }, name: 'Red time in this stage', means: "All the allowed time is used. The part is late.", match: '#rma-u-head .sv-job-idle.breach' },
        { look: { kind: 'icon', tone: 'brand', text: '✓' }, name: 'Step: ticked pink dot', means: "This step is done. Under it is its date or fact, for example `Valid till 12 Mar` or the centre's RMA number.", match: '.rma-steps .sv2-step.is-done .sv2-step-dot' },
        { look: { kind: 'ring', tone: 'brand', text: '3' }, name: 'Step: pink ring with a number', means: "This is the step being worked on now. The line under it says what it is waiting for.", match: '.rma-steps .sv2-step.is-now .sv2-step-dot' },
        { look: { kind: 'ring', tone: 'warning', text: '4' }, name: 'Step: amber ring and late', means: "The current step is late.", match: '.rma-steps .sv2-step.is-now.is-late .sv2-step-dot' },
        { look: { kind: 'ring', tone: 'muted', text: '6' }, name: 'Step: plain ring', means: "A step still to come.", match: '.rma-steps .sv2-step.is-todo .sv2-step-dot' },
        { look: { kind: 'icon', tone: 'danger', text: '✕' }, name: 'Step: red cross', means: "The claim stopped at this step. The reason is written under it: no fault found, out of warranty, physical damage, tampered sticker, invoice missing, rejected by the centre, or lost at the centre.", match: '.rma-steps .sv2-step.is-failed .sv2-step-dot' },
        { look: { kind: 'icon', tone: 'muted', text: '–' }, name: 'Step: dashed dot with a struck-through label', means: "Skipped. The claim stopped earlier, and the part still goes back to the customer.", match: '.rma-steps .sv2-step.is-skipped .sv2-step-dot' },
        { look: { kind: 'text', tone: 'warning', text: 'Before it can go to the service centre' }, name: 'Amber box: what is stopping it', means: "The plain list of things still needed before the next move. Fix each one and the box goes.", match: '#rma-u-gates .rma-gates:not(.is-note)' },
        { look: { kind: 'text', tone: 'muted', text: 'Not on this part yet…' }, name: 'Grey note box', means: "A note, not a block. For example your access cannot see the ticket's photos, so they are checked when the part moves.", match: '#rma-u-gates .rma-gates.is-note' },
        { look: { kind: 'text', tone: 'brand', text: 'Next step' }, name: 'Next step line', means: "The one button to press now, and alternatives after `or`.", match: '#rma-u-steps .rma-next' },
        { look: { kind: 'chip', tone: 'ink', text: 'Customer can see this' }, name: 'History tag: Customer can see this', means: "That entry shows on the customer's tracking page. `Internal only` entries do not.", match: '#rma-h-timeline .sv-ev-tag' }
      ],
      tips: [
        "Press **Claim** to become the handler of a part nobody has taken. It needs tech or higher.",
        "**Copy tracking link** and **Customer view** show what the customer sees.",
        "Notes in **History** are internal unless you tick `The customer can see this note`.",
        "Photos are private. Invoices, serial photos and vendor documents are never shown to the customer."
      ],
      problems: [
        { q: '"Someone moved this part to … already."', a: "Another person moved it a moment ago. Press **Refresh** and look again." },
        { q: '"Not yet: …" when pressing Move', a: "That list is what is still missing. Do those, then press **Move** again." },
        { q: 'The fields are greyed out', a: "The part is closed, or your role is below desk. Closed parts are locked." },
        { q: '"This part has moved on — close this and look again."', a: "Somebody else changed it while your dialog was open. Close the dialog and check the part." }
      ],
      related: ['rma.stages', 'rma.vendor', 'rma.fee', 'rma.serial', 'rma.handover']
    },

    {
      id: 'rma.stages',
      module: 'rma',
      title: 'Stages, steps and how a claim ends',
      summary: "Twelve stage words, in the order a part usually goes through them, who has the next move at each, and the ways a claim can end.",
      who: "Everyone with an RMA role.",
      region: ['#rma-root .rma-board', '.rma-steps'],
      keywords: 'stage status expected received testing awaiting docs ready to ship with vendor back from vendor customer decision ready to return returning closed outcome disposition vendor result limit budget days',
      steps: [
        { t: "**Expected — not in hand**: logged, but the part has not reached us. It can only be received, or closed as `Claim withdrawn`. Allowed time: 3 days." },
        { t: "**With our technician**: our technician pulled it on a site visit. It can be received, sent straight to the vendor, or withdrawn. Allowed time: 1 day." },
        { t: "**Received**: at the shop, to be checked. Allowed time: 1 day." },
        { t: "**Testing**: being checked. Allowed time: 2 days." },
        { t: "**Waiting on documents / approval**: we need an invoice, a photo or the customer's go-ahead. Allowed time: 3 days." },
        { t: "**Ready to ship to vendor**: checked and verified, waiting to be sent. Allowed time: 3 days." },
        { t: "**With vendor**: at the manufacturer or centre. It is entered only with **Dispatch** and left only with **Record the vendor result**. The clock is the expected-back date." },
        { t: "**Back from vendor**: returned, to be tested or handed on. Allowed time: 1 day." },
        { t: "**Waiting on customer decision**: for example the claim was rejected or the part lost. Allowed time: 3 days." },
        { t: "**Ready to return**: ready to go back. Allowed time: 5 days for collect in store, 1 day for courier or with the device." },
        { t: "**Returning by courier**: on its way to the customer (needs the AWB). Allowed time: 4 days." },
        { t: "**Closed**: finished. Choose how it ended (see below). Closed parts lock." },
        { t: "The eight steps shown on the bar are: **Ticket created**, **Component checked**, **Bill verified**, **Submitted**, **RMA Accepted**, **Ready at centre**, **Collected**, **Completed**." }
      ],
      signs: [
        { look: { kind: 'text', tone: 'ink', text: 'Just in' }, name: 'Column: Just in', means: "Expected, with our technician, or just received.", match: '.rma-col.sv-col-intake .sv-col-name' },
        { look: { kind: 'text', tone: 'ink', text: 'On us' }, name: 'Column: On us', means: "Testing, shipping and returning. The shop has the move.", match: '.rma-col.sv-col-shop .sv-col-name' },
        { look: { kind: 'text', tone: 'ink', text: 'On the customer' }, name: 'Column: On the customer', means: "Documents, decisions, collection. We are waiting on them.", match: '.rma-col.sv-col-customer .sv-col-name' },
        { look: { kind: 'text', tone: 'ink', text: 'On a third party' }, name: 'Column: On a third party', means: "Vendors and couriers have it.", match: '.rma-col.sv-col-third .sv-col-name' },
        { look: { kind: 'text', tone: 'ink', text: 'Closed today' }, name: 'Column: Closed today', means: "Closed since midnight. It empties overnight.", match: '.rma-col.sv-col-closed .sv-col-name' }
      ],
      tips: [
        "**How a vendor can answer:** `Replaced`, `Repaired`, `Credit note`, `Rejected`, `Lost`, or `Shipped straight to the customer`.",
        "**How a claim can end:** Fitted back in your device; Replaced under warranty; Repaired under warranty; Settled with the manufacturer by credit; Warranty claim declined — part returned; No fault found — part returned; Out of warranty — part returned; Claim withdrawn; Moved to a paid repair; Replaced from our stock; Disposed of with your consent; Settled for a lost part.",
        "A part that never reached us can only be closed as `Claim withdrawn`.",
        "A part must have its handling fee paid or waived before it can close."
      ],
      problems: [
        { q: '"A part at … cannot move to …"', a: "That jump is not allowed. Use the buttons under **Next step**, or pick from the stages offered in the **Move** list." },
        { q: '"Choose how it ended."', a: "Pick an outcome in the **Move** box before closing. The customer reads it." }
      ],
      related: ['rma.part', 'rma.vendor', 'rma.fee', 'rma.board']
    },

    {
      id: 'rma.vendor',
      module: 'rma',
      title: 'Sending a part to the vendor, and getting it back',
      summary: "Check, verify, pick the centre, dispatch, record what the centre says, and record what comes back. **Ship to vendor** sends several parts in one parcel.",
      who: "Desk and above. The **Centres & brands** lists can be edited by desk and above too.",
      anchors: [{ sel: '#rma-root .rma-ship-head', place: 'append', small: true }],
      region: ['#rma-root .rma-ship-group', '#rma-root .rma-vendors'],
      keywords: 'vendor dispatch ship centre brand route courier awb expected back accepted ready replacement result collect rejected lost',
      before: [
        "The part must be checked (**Component checked**) and verified (**Bill and component cross-verified**) first.",
        "New parts need the serial photo. Drives need what happened to the data. Parts bought elsewhere need the customer's invoice (or a warranty-check screenshot) and an accepted handling fee. Brands marked `Claims need no invoice` (like Intel and WD) skip the invoice."
      ],
      steps: [
        { t: "On the part, press **Record the check**. Pick `Fault confirmed` or `No fault found` and write what you tested." },
        { t: "Press **Verify bill and part**. Type the invoice details and warranty, tick the four physical checks, pick the **Service centre** and `Eligible — prepare the claim`." },
        { t: "Open **Ship to vendor**. Parts are grouped by vendor. A part with no vendor sits in **Choose a vendor**. Pick one from its drop-down." },
        { t: "Tick the parts that go in the same parcel. A greyed row lists what is still missing." },
        { t: "Press **Dispatch selected (N)…**. Pick `Courier`, `Hand delivered`, `Vendor picked it up` or `Bus parcel`, and fill the courier and AWB (or who carried it). Press **Dispatch**." },
        { t: "The parts become **With vendor**. The expected-back date comes from the vendor's usual days." },
        { t: "When the centre replies, press **RMA Accepted** and type their RMA or job number. Use **Update the status** later: `In repair`, `Waiting for stock`, `Model change offered`, `Credit note`." },
        { t: "When the centre says it is ready, press **Ready at the centre**: `We collect it` (we have 2 days) or `They courier it to us`." },
        { t: "When it is in your hand, press **Collected — back with us** or **Received — back with us**. Or use **Record the vendor result** for a different answer." },
        { t: "Replaced needs the replacement part's serial. Rejected and Lost need the vendor's reason. Then press **Ready for the customer**." }
      ],
      signs: [
        { look: { kind: 'text', tone: 'warning', text: 'Choose a vendor' }, name: 'Amber group: Choose a vendor', means: "These parts are ready but have no vendor yet.", match: '.rma-ship-group.is-novendor' },
        { look: { kind: 'bar', tone: 'muted' }, name: 'Greyed ship row with a disabled tick', means: "Cannot ship yet. The bullets under it list what is missing. `Checking photos…` means the photo check is still running.", match: '.rma-ship-row.is-blocked' },
        { look: { kind: 'text', tone: 'warning', text: 'Add a clear photo of the serial number.' }, name: 'Bullet list under a row', means: "A gate that has not been met. Fix it on the part, then press **Recheck photos**.", match: '.rma-gate-list' },
        { look: { kind: 'text', tone: 'muted', text: 'Acro (inactive)' }, name: 'Faded centre row', means: "A centre marked `No longer used`. It is hidden from the pickers. A part still set to it waits under **Choose a vendor** on the ship list.", match: '.rma-table tr.is-inactive' },
        { look: { kind: 'chip', tone: 'ink', text: 'Acro (RAM)' }, name: 'Route chip on a brand', means: "The centre that brand goes to, for a part type or model. Click to edit, **×** to remove it. The most specific match is suggested first when a part is verified.", match: '.rma-route' }
      ],
      tips: [
        "Each part keeps its own tracking, even in one parcel.",
        "Name customers see: they are told the brand, or the vendor's public name. Never put a distributor's name there.",
        "A vendor past its expected-back date turns the card red with **late**. That is your cue to chase.",
        "Edit a brand's warranty months and where it goes under **Centres & brands**."
      ],
      problems: [
        { q: '"Enter the AWB from the courier slip."', a: "Courier dispatch needs the courier name and the AWB. For hand delivery or pickup, say who carried it or add a note." },
        { q: '"Something changed: RM… is no longer ready to ship."', a: "Somebody moved that part. Close the dialog and check the list." },
        { q: '"Enter the replacement part\'s serial."', a: "When the vendor replaced it, type the serial printed on the new part." },
        { q: '"This part is no longer with the vendor."', a: "Someone already recorded the result. Close the dialog and look again." }
      ],
      related: ['rma.part', 'rma.stages', 'rma.fee', 'rma.serial']
    },

    {
      id: 'rma.fee',
      module: 'rma',
      title: 'Handling fees',
      summary: "A part bought elsewhere is a paid handling service. The fee is quoted, accepted, then paid. A lead can waive it, and it must be paid or waived before a part closes.",
      who: "Desk and above quote, accept and mark paid. Only a lead (rank 3 and up) can waive.",
      anchors: [{ sel: '#rma-u-fee .rma-fee-top', place: 'append', small: true }],
      region: ['#rma-u-fee'],
      keywords: 'handling fee quote accept paid waive bill number bought elsewhere zero invoice',
      before: [
        "The suggested amounts: graphics card ₹500, motherboard ₹400, processor ₹400, monitor ₹500, laptop ₹500, power supply ₹300, RAM, SSD and hard drive ₹200, anything else ₹300. You can type a different amount."
      ],
      steps: [
        { t: "Open the part, **Details** tab, and find the **Handling fee** box." },
        { t: "Press **Add a handling fee…**, check the amount and press **Save fee**. The status is `Quoted — not accepted yet`." },
        { t: "When the customer agrees, press **Customer accepted…** and note how they agreed. The status is `Accepted — to collect`. The part can now ship." },
        { t: "When they pay, press **Mark paid…** and type the **Bill no.** from the counter. The status is `Paid`." },
        { t: "A lead can press **Waive…** instead and must write why. It is recorded with their name. The status is `Waived`." },
        { t: "Need a different amount while it is only quoted? Press **Change amount…**." }
      ],
      signs: [
        { look: { kind: 'chip', tone: 'warning', text: 'Quoted — not accepted yet' }, name: 'Amber pill: Quoted', means: "Quoted. The customer has not said yes.", match: '#rma-u-fee .rma-fee-quoted' },
        { look: { kind: 'chip', tone: 'danger', text: 'Accepted — to collect' }, name: 'Red pill: Accepted', means: "They agreed but have not paid. Collect it before closing.", match: '#rma-u-fee .rma-fee-accepted' },
        { look: { kind: 'chip', tone: 'success', text: 'Paid' }, name: 'Green pill: Paid', means: "Settled.", match: '#rma-u-fee .rma-fee-paid' },
        { look: { kind: 'chip', tone: 'muted', text: 'Waived' }, name: 'Grey pill: Waived', means: "A lead waived it.", match: '#rma-u-fee .rma-fee-waived' }
      ],
      tips: [
        "A fee of ₹0 is a waiver, not a quote. Only a lead can record it, with a reason.",
        "Parts from our own stock and parts bought at Neo Tokyo have no fee.",
        "The **Fees to collect** tile on the board adds up the accepted but unpaid fees."
      ],
      problems: [
        { q: '"Only a lead can waive a fee."', a: "Ask a lead to press **Waive…** and give the reason." },
        { q: '"A zero fee is a waiver — ask a lead to waive it."', a: "Do not accept or mark paid a ₹0 fee. Either change it to the real amount or ask a lead to waive it." },
        { q: '"Enter the bill number…"', a: "**Mark paid…** needs the bill number from the counter, so the money can be traced." },
        { q: '"The handling fee is still … Mark it paid or waived first."', a: "Closing is refused while the fee is quoted or accepted. Settle it, then close." },
        { q: '"The customer has not accepted the handling fee yet."', a: "The part cannot ship until the fee is accepted, paid or waived." }
      ],
      related: ['rma.part', 'rma.vendor', 'rma.stages']
    },

    {
      id: 'rma.handover',
      module: 'rma',
      title: 'Handing a part to the QC lead',
      summary: "When a part did not come from the customer, write down who gave it to the QC lead and when. It is saved once for every part in the same box.",
      who: "Desk and above write it. Not asked for shop stock or a part from a customer.",
      anchors: [{ sel: '#rma-u-handed .sb-card-t', place: 'append', small: true }],
      region: ['#rma-u-handed', '#rma-in-handed'],
      keywords: 'handover handed given by qc lead third-party technician our technician custody',
      steps: [
        { t: "In **New RMA**, pick `Third-party technician` or `Our technician` as the sender. A box appears: **Who gave it to** the QC lead." },
        { t: "Type who gave it under **Given by**. The **Date and time given** starts as now." },
        { t: "Create the RMA as usual. A courier box that is only expected asks for it later, when you mark it received." },
        { t: "Already created and you forgot? Open the part, **Details** tab. In the card **Given to … by** press **Write it**. Press **Change** to correct it." }
      ],
      signs: [
        { look: { kind: 'text', tone: 'ink', text: 'Given to Rahul by' }, name: 'Card: Given to … by', means: "Who handed the part to the QC lead, and when. It says `Not written yet` until someone saves it.", match: '#rma-u-handed .sb-card' }
      ],
      tips: [
        "The QC lead's name is filled in only when exactly one active person has the designation QC Lead. Otherwise it just says the QC lead.",
        "The time cannot be in the future."
      ],
      problems: [
        { q: '"Write who gave it to …"', a: "The name is required. Type the person who handed it over." },
        { q: '"The date and time it was given is in the future."', a: "Fix the date and time. Allow only a few minutes of difference." }
      ],
      related: ['rma.new', 'rma.part']
    },

    {
      id: 'rma.lookup',
      module: 'rma',
      title: 'Serial lookup and customer history',
      summary: "Type a serial and the app shows what the shop already knows about it. From a customer's phone number you can open their whole history in one page.",
      who: "Anyone who can open New RMA or the ticket summary.",
      anchors: [{ sel: '#ch-page .ch-name', place: 'append', small: true }],
      region: ['#rma-intake-root .nt-sh', '#ch-page'],
      keywords: 'serial lookup history repeat fault earlier claims customer history warranty ended use these details tabs',
      steps: [
        { t: "Type at least 5 letters or digits in a part's **Serial number** box in **New RMA**. After a moment a box appears under it." },
        { t: "Read the heading: `This part has been claimed before`, `This serial has been in for service`, `This part went into a Neo Tokyo build`, or `New serial — nothing on record for it.`" },
        { t: "Repeat fault? On an earlier RMA row press **Use these details**. The type, brand, model, invoice, purchase date, build link and where bought are copied into the part. Check the fault and condition for this claim." },
        { t: "For a customer, type their number in **New RMA** and press **Customer history**. It also opens from the ticket summary." },
        { t: "Use the tabs **All**, **Service**, **RMA** and **Builds**. Click a row to open that ticket. Closing it brings you back here." },
        { t: "Press the **×** or `Esc` to close the page." }
      ],
      signs: [
        { look: { kind: 'chip', tone: 'brand', text: 'RMA' }, name: 'Pink RMA tag', means: "An earlier warranty claim for this serial (or a customer's RMA part).", match: '.nt-sh-tag.rma, .ch-row.t-rma .ch-tag' },
        { look: { kind: 'chip', tone: 'info', text: 'Service' }, name: 'Blue Service tag', means: "A service ticket it came in on.", match: '.nt-sh-tag.svc, .ch-row.t-svc .ch-tag' },
        { look: { kind: 'chip', tone: 'success', text: 'Build' }, name: 'Green Build tag', means: "A Neo Tokyo build it went into, or a build the customer bought.", match: '.nt-sh-tag.bld, .ch-row.t-bld .ch-tag' },
        { look: { kind: 'dot', tone: 'brand' }, name: 'Pink dot on the lookup heading', means: "This serial has history. Read it before you log the part.", match: '.nt-sh-dot' },
        { look: { kind: 'chip', tone: 'brand', text: 'Claimed 3 Nov' }, name: 'Pink status on a history row', means: "Still open. A grey status means closed, and shows how it ended.", match: '.ch-status.open' },
        { look: { kind: 'chip', tone: 'success', text: 'Warranty till 3 May 2027' }, name: 'Green warranty chip', means: "The warranty on that claim is still running.", match: '.ch-chip:not(.muted)' },
        { look: { kind: 'chip', tone: 'muted', text: 'Warranty ended 3 May 2026' }, name: 'Grey warranty chip', means: "The warranty on that claim has ended.", match: '.ch-chip.muted' },
        { look: { kind: 'text', tone: 'muted', text: 'New serial — nothing on record for it.' }, name: 'Dashed grey box', means: "Nothing on record for this serial. It is new to us.", match: '.nt-sh .nt-sh-none' }
      ],
      tips: [
        "The serial lookup never stops you. It is only a help.",
        "Claims whose warranty has ended are not listed under a serial. The box says how many there were. They stay in the customer's history.",
        "Service history is kept for good, and RMA claims stay in the customer's page after the warranty ends."
      ],
      problems: [
        { q: '"Customer history is not available here."', a: "This copy of the app does not have it yet. Update the app." },
        { q: '"That build is not on this PC yet."', a: "Open the QC screen once to load the builds, then open it again." }
      ],
      related: ['rma.new', 'care.desk', 'acct.history']
    },

    {
      id: 'rma.delete',
      module: 'rma',
      title: 'Deleting an RMA ticket',
      summary: "Only specific people can delete a ticket, and they must say why. Nothing is lost: the whole ticket is kept, and only the owner can put it back.",
      who: "The owner, and the people the owner has named. The button does not show for anyone else.",
      anchors: [{ sel: '#rma-u-delete [data-act="delete-ticket"]', place: 'after', small: true }],
      region: ['#rma-u-delete'],
      keywords: 'delete remove ticket reason restore deleted history owner entered twice wrong customer test',
      before: [
        "Check you have the right part. The photos and history go with it and its tracking link stops working."
      ],
      steps: [
        { t: "Open the part and go to the **Details** tab. The button is at the very bottom." },
        { t: "Press **Delete this ticket**." },
        { t: "Read the red warnings, if any: the part is at the service centre, the handling fee was paid, or the ticket is finished." },
        { t: "Write why it is deleted, for example `Entered twice`. Non-owners must write at least 5 characters. The owner can leave it empty." },
        { t: "Press **Delete the ticket**. The panel closes." },
        { t: "To put it back, the owner opens **History**, presses **Deleted**, and then **Restore**." }
      ],
      signs: [
        { look: { kind: 'btn', tone: 'danger', text: 'Delete this ticket' }, name: 'Red-edged delete button', means: "Opens the delete dialog. Nothing is deleted until you press **Delete the ticket**.", match: '#rma-u-delete [data-act="delete-ticket"]' }
      ],
      tips: [
        "The owner sees who deleted a ticket and why, and when.",
        "If the ticket was a mistake, tell the owner. Do not try to log it again until it is restored or confirmed gone."
      ],
      problems: [
        { q: '"Write why this ticket is deleted."', a: "Type a reason of at least 5 characters." },
        { q: '"You can\'t delete tickets."', a: "Your account is not on the list of people who can. Ask the owner." },
        { q: '"That ticket is already gone."', a: "Someone deleted it first. The owner can restore it from **History**." }
      ],
      related: ['rma.part', 'acct.history']
    }
  ]);
})();
