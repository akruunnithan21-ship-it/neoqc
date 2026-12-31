/* Help guides: the Customers desk (care.js, care-model.js, care-bits.js). */
(function () {
  'use strict';
  if (!window.NeoHelp) return;

  NeoHelp.addMany([
    {
      id: 'care.desk',
      module: 'care',
      title: 'The Customers desk',
      summary: 'Your call list. The left side says **who to contact and why**, loudest first; the right side shows everything the shop holds for the customer you pick, and the exact sentence to tell them.',
      who: 'Leads (rank 3 and up), and customer success staff — both need a Service or RMA role. Customer success staff land here when they sign in.',
      screen: 'care-screen',
      anchors: [{ sel: '#care-screen > .cd-nav', place: 'append', big: true }],
      region: ['#care-screen .cd-nav', '#cd-views'],
      keywords: 'call list customer success care desk ancy contact',
      before: [
        'The rule the desk follows: **every open job gets an update at least every 2 days**. A job less than a day old is not counted as "never told".',
        'One customer = one phone number. Two tickets with the same number are the same customer, even if the names are spelt differently.'
      ],
      steps: [
        { t: 'Open **Customers** on the left supertab. The line under the greeting says how many people to contact and who to start with.' },
        { t: 'Stay on the `To contact` pill. Work down the headings in order: **Do these first**, **Get an answer**, **Share what\'s new**, **Check in**, then **Tried, try again later**.' },
        { t: 'Click a customer. On the right, read the step bar (where the job is), the sentence in the box (what to say), and the four boxes under it (who has it, the date, last told, next update).' },
        { t: 'Tell them: **Send on WhatsApp**, or phone them and press **Log a call**. Pick when you will update them next before you save.', tip: 'Only "Told them" and "They contacted us" count as told. A WhatsApp that was only opened does not.' },
        { t: 'Something the next person should know about the customer themselves? Press **Add a note** under their name. It stays on the customer, not on one ticket, and shows in **Past visits** too.', tip: 'The customer never sees notes. You can remove your own; leads can remove any.' },
        { t: 'The customer leaves the list until something changes: the job moves on, the date you agreed arrives, or two days pass.' },
        { t: 'Use the other pills when you need them: `Ready` (waiting to collect), `Late` (date passed), `Waiting` (we need their answer), `No date`, `All`.' }
      ],
      signs: [
        { look: { kind: 'chip', tone: 'brand', text: 'To contact 6' }, name: 'Filter pill with a count', means: 'Shows only that group. The number is how many customers are in it. A grey pill has nobody in it.', match: '#cd-views button' },
        { look: { kind: 'text', tone: 'danger', text: '3' }, name: 'Red number on the Late pill', means: 'Some jobs are past the date we gave the customer.', match: '#cd-views .late, #cd-views [data-view="late"]' },
        { look: { kind: 'text', tone: 'danger', text: 'Do these first' }, name: 'Red heading: Do these first', means: 'Ready but not told, late, or an update you promised is due today. Call these before anything else.', match: '#cd-list .cd-group.g-first, #cd-list .cd-group:first-of-type' },
        { look: { kind: 'text', tone: 'ink', text: 'Get an answer' }, name: 'Heading: Get an answer', means: 'We are waiting for the customer to decide something (a quote, a document, their approval).' },
        { look: { kind: 'text', tone: 'ink', text: 'Share what\'s new' }, name: 'Heading: Share what\'s new', means: 'The job moved on, the workshop answered their question, or they have never been told anything.' },
        { look: { kind: 'text', tone: 'ink', text: 'Check in' }, name: 'Heading: Check in', means: 'Ready but not collected for over 2 days, or nothing said for over 2 days.' },
        { look: { kind: 'text', tone: 'muted', text: 'Tried, try again…' }, name: 'Heading: Tried, try again later', means: 'You logged "No answer" less than 2 hours ago. They come back up after 2 hours.' },
        { look: { kind: 'icon', tone: 'danger', text: 'AK' }, name: 'Red avatar', means: 'Urgent: ready and not told, late, or a promised update is due.', match: '#cd-list .cd-av' },
        { look: { kind: 'icon', tone: 'warning', text: 'AK' }, name: 'Amber avatar', means: 'Waiting on the customer, ready and not collected, or quiet for too long.' },
        { look: { kind: 'icon', tone: 'brand', text: 'AK' }, name: 'Pink avatar', means: 'News to share: the job moved on, the workshop answered, or they were never told.' },
        { look: { kind: 'icon', tone: 'success', text: 'AK' }, name: 'Green avatar', means: 'Ready, and the customer has been told.' },
        { look: { kind: 'icon', tone: 'muted', text: '?' }, name: 'Avatar with a ?', means: 'No phone number on the ticket, so this job cannot be joined to a customer. Add the number on the ticket.' },
        { look: { kind: 'text', tone: 'ink', text: '+2' }, name: 'Bold +N after the device', means: 'This customer has N more open jobs. Pick them in the tabs on the right.' },
        { look: { kind: 'dot', tone: 'danger' }, name: 'Red dot on the Customers icon (left supertab)', means: 'Someone is still in "To contact". Shown to customer success staff only.', match: '#app-rail .rail-item[data-section="care"]' }
      ],
      tips: [
        'Press `/` to jump to the search box from anywhere on this screen. Use the `↑` `↓` keys to move through customers, `Esc` to clear.',
        'The list refreshes itself every minute and whenever anything changes, so there is no refresh button.',
        'Builds are view-only here. To change a build, open it from QC.'
      ],
      problems: [
        { q: 'A yellow note says "Calls cannot be saved yet"', a: 'The contact log is not on the server. The list still shows what is ready, late or waiting, but it cannot know who was told, and **Log a call** is off. Tell the developer.' },
        { q: '"Could not load the shop\'s work"', a: 'Check the internet and that you are still signed in, then open another screen and come back.' },
        { q: 'A customer I already called is still on the list', a: 'Check that you saved a **Log a call** with "Told them", for the right job. "No answer" and "WhatsApp opened" do not count. If the job is late, it stays until you log a call about it after the promised day.' }
      ],
      related: ['care.find', 'care.tell', 'care.late', 'care.ask', 'start.tour']
    },

    {
      id: 'care.find',
      module: 'care',
      title: 'Finding a customer who is calling',
      summary: 'Type anything you know — name, phone in any format, ticket or RMA code, or a serial — and pick them from the list. Search looks through finished work too.',
      who: 'Anyone who can open the Customers desk.',
      anchors: [{ sel: '#care-screen .cd-search', place: 'append', small: true }],
      region: ['#care-screen .cd-search', '#cd-page .cd-cust', '#cd-page .cd-picks'],
      keywords: 'search phone code serial lookup past visits history',
      steps: [
        { t: 'Click the search box or press `/`.' },
        { t: 'Type what the caller tells you: a name, phone number (spaces and +91 do not matter, any 4 or more digits match), a code like a ticket or RMA number, the device, or a serial.', tip: 'Every word you type must match, so two words narrow it down. Search ignores the pill you were on.' },
        { t: 'Pick the customer (click, or `↑` `↓` then look on the right).' },
        { t: 'If they have more than one job, pick the right one in the tabs at the top of their page. Open jobs come first; finished ones are dimmed.' },
        { t: 'Nothing found? Type the **full** phone number. A **Look in past tickets** button appears and searches everything this number ever brought in.' },
        { t: 'For older visits, press **Past visits** next to their name, or **History** at the top right.' }
      ],
      signs: [
        { look: { kind: 'btn', tone: 'ink', text: '98470 12345 ⧉' }, name: 'Phone number button', means: 'Click to copy the number with +91, ready to paste into a dialler or WhatsApp.', match: '#cd-page .cd-phone' },
        { look: { kind: 'text', tone: 'muted', text: 'No mobile number' }, name: 'No mobile number on record', means: 'The ticket has no usable mobile number. WhatsApp is off for this customer until the number is fixed on the ticket.', match: '#cd-page .cd-nophone' },
        { look: { kind: 'btn', tone: 'ink', text: 'Repair · Ready' }, name: 'Work tabs', means: 'One tab per job this customer has with us. The coloured word is that job\'s state. Dimmed tabs are finished or closed.', match: '#cd-page .cd-pick' },
        { look: { kind: 'icon', tone: 'ink', text: '▭' }, name: 'PC icon', means: 'A new PC build.' },
        { look: { kind: 'icon', tone: 'ink', text: '🔧' }, name: 'Wrench icon', means: 'A Service job: a repair in the shop, a visit, or remote help.' },
        { look: { kind: 'icon', tone: 'ink', text: '🛡' }, name: 'Shield with a tick', means: 'A warranty (RMA) part.' }
      ],
      problems: [
        { q: 'The customer says they have two tickets but I see one', a: 'The other ticket probably has a different phone number. Search by the code on their receipt instead.' }
      ],
      related: ['care.desk', 'care.tell', 'acct.history']
    },

    {
      id: 'care.tell',
      module: 'care',
      title: 'Telling a customer (WhatsApp or a call)',
      summary: 'Use the sentence in the box — it is written for the customer. Send it on WhatsApp or phone them, then log what happened and when you will update them next.',
      who: 'Anyone who can open the Customers desk. The contact log must be on the server.',
      anchors: [{ sel: '#cd-page .cd-say .cd-acts', place: 'append' }],
      region: ['#cd-page .cd-say', '#cd-page .cd-cells', '#cd-page .cd-journey'],
      keywords: 'whatsapp log a call told no answer next update say sentence',
      before: [
        'Read the step bar and the four boxes first, so you know who has the job and what date we gave.',
        'If a red line says **Check with QC first**, do not tell the customer the PC passed every check. Open the build and ask QC.'
      ],
      steps: [
        { t: '**On WhatsApp:** press **Send on WhatsApp**. Check the message (it already has the code and the tracking link), then **Open WhatsApp**.' },
        { t: 'Press send inside WhatsApp. Nothing is sent until you do.' },
        { t: 'Back in the app, answer **Was the message sent?** with **Yes, log it**. Only then does it count as told.', tip: 'If you forgot, the box shows "WhatsApp was opened… Nobody has said it was sent." Press **It was sent, log it**.' },
        { t: '**On the phone:** call them, then press **Log a call**.' },
        { t: 'If they have more than one open job, tick every job you talked about. One entry is saved for each.' },
        { t: 'Choose how you contacted them (Phone call, WhatsApp, In person, SMS, Email) and how it went: **Told them**, **They contacted us**, or **No answer**.' },
        { t: 'Check the text under "What did you tell them?". Staff see this; the customer does not.' },
        { t: 'Choose **When will you update them next?** — Tomorrow, In 2 days, In a week or another day. They come back to the top of your list that morning (10:00).', tip: 'Choosing a day is a promise. Pick one you can keep.' },
        { t: 'Press **Save**. "Contact logged." confirms it.' }
      ],
      signs: [
        { look: { kind: 'text', tone: 'danger', text: 'Ready, not told' }, name: 'Red reason line', means: 'Act today: ready and not told, late, or an update you promised is due.', match: '#cd-page .cd-why.tone-red, #cd-list .tone-red' },
        { look: { kind: 'text', tone: 'warning', text: 'Waiting for…' }, name: 'Amber reason line', means: 'Waiting for the customer, or quiet for over 2 days.', match: '#cd-page .cd-why.tone-amber, #cd-list .tone-amber' },
        { look: { kind: 'text', tone: 'brand', text: 'Moved on…' }, name: 'Pink reason line', means: 'News to pass on: the job moved to a new step, or the workshop answered.', match: '#cd-page .cd-why.tone-pink, #cd-list .tone-pink' },
        { look: { kind: 'text', tone: 'success', text: 'Up to date' }, name: 'Green: Up to date', means: 'The customer knows everything. Nothing to do until the next update date.', match: '#cd-page .cd-why.tone-green, #cd-list .tone-green' },
        { look: { kind: 'text', tone: 'warning', text: 'Late, and they know' }, name: 'Late, and they know', means: 'The date passed, but you told them after it. Keep them updated.' },
        { look: { kind: 'ring', tone: 'brand' }, name: 'Step bar: ring with a number', means: 'The step the job is at now. "since …" says when it got there.', match: '#cd-page .cd-journey li.is-now' },
        { look: { kind: 'icon', tone: 'brand', text: '✓' }, name: 'Step bar: pink tick', means: 'A step that is done. The date under it is when.', match: '#cd-page .cd-journey li.is-done' },
        { look: { kind: 'icon', tone: 'danger', text: '✕' }, name: 'Step bar: red ✕', means: 'Warranty only: the claim stopped here (no fault found, out of warranty, damage, sticker, no invoice).', match: '#cd-page .cd-journey li.is-failed' },
        { look: { kind: 'icon', tone: 'muted', text: '–' }, name: 'Step bar: dashed –', means: 'A step this job skipped.', match: '#cd-page .cd-journey li.is-skipped' },
        { look: { kind: 'icon', tone: 'muted', text: '4' }, name: 'Step bar: plain number', means: 'A step still to come.', match: '#cd-page .cd-journey li.is-todo' },
        { look: { kind: 'text', tone: 'danger', text: '2 days over' }, name: 'Red value in a box', means: 'Over its time: late, or the next update is due now, or the job has been at this step too long.', match: '#cd-page .cd-cell.bad, #cd-page .cd-cells .bad' },
        { look: { kind: 'text', tone: 'warning', text: 'No date yet' }, name: 'Amber value in a box', means: 'Something is missing: no technician yet, no date yet, or the customer was never told.', match: '#cd-page .cd-cell.warn, #cd-page .cd-cells .warn' },
        { look: { kind: 'text', tone: 'success', text: 'Ready' }, name: 'Green value in a box', means: 'Ready for the customer.', match: '#cd-page .cd-cell.ok, #cd-page .cd-cells .ok' },
        { look: { kind: 'icon', tone: 'ink', text: '⧉' }, name: 'Copy icon next to the sentence', means: 'Copies the sentence to paste anywhere.', match: '#cd-page .cd-iconbtn[data-cd="copy"]' }
      ],
      tips: [
        'The sentence never names a distributor, a price or a technician\'s private note. The Details card is for staff only.',
        'A call about a Service ticket also counts for its warranty part. The Last told box then says "Told through the ticket".',
        'Saving twice is safe: the app never logs the same call twice.'
      ],
      problems: [
        { q: '**Send on WhatsApp** is greyed out', a: 'The ticket has no valid mobile number. Fix the number on the Service or RMA ticket (or the build).' },
        { q: '**Log a call** is greyed out', a: '"Loading the contact log" — wait a second. "The contact log is not on the server yet" — tell the developer.' },
        { q: '"Write what was said."', a: 'Add a line about what you told them. It is not needed when you choose "No answer".' },
        { q: '"Not saved — <code>: <reason>"', a: 'That job was not logged. If it says "Some were saved", the other ticked jobs did save. Fix the reason and save again; it will not double up.' }
      ],
      related: ['care.desk', 'care.late', 'care.ask']
    },

    {
      id: 'care.late',
      module: 'care',
      title: 'Late jobs and promised dates',
      summary: 'A job is late when the date we gave the customer has passed. Get a new date from the workshop first, then tell the customer. It leaves the late list once you log a call about it after that date.',
      who: 'Anyone on the desk can see it. Setting or changing a Service date needs a Service role (desk or above).',
      anchors: [{ sel: '#cd-page .cd-say-w.late', place: 'append', small: true }],
      region: ['#cd-page .cd-say-w'],
      keywords: 'late overdue promised date set a date change the date deadline',
      steps: [
        { t: 'Click the `Late` pill. Each row says what we promised and by how much it is over.' },
        { t: 'Ask the workshop for a realistic new date (use **Ask the workshop**, or ask the technician named in the **With** box).' },
        { t: 'For a Service ticket, press **Change the date**, pick the new day, **Save the date**.', tip: 'The customer sees this date on their tracking page, so agree it with the technician first.' },
        { t: 'Tell the customer the new date and **Log a call**.' },
        { t: 'If a Service ticket shows **Set a date**, it has no date at all. Agree one and set it — the customer should always have a date.' }
      ],
      signs: [
        { look: { kind: 'text', tone: 'danger', text: 'We had promised…' }, name: 'Red line under the sentence', means: 'We missed the date we gave. Get a new date before you call.', match: '#cd-page .cd-say-w.late' },
        { look: { kind: 'text', tone: 'danger', text: 'Expected back' }, name: 'Expected back … N days over', means: 'Warranty part: the vendor is late returning it.' },
        { look: { kind: 'text', tone: 'danger', text: 'Collect by' }, name: 'To collect from the centre by … N days over', means: 'Warranty part: it is ready at the service centre and we have not collected it.' }
      ],
      tips: ['Dates are whole days: a promise holds until the end of that day. Lateness is counted in calendar days.'],
      problems: [
        { q: 'There is no Change the date button', a: 'Only Service tickets have a date you can set here, and you need a Service role. Build and warranty dates are set by QC and RMA.' },
        { q: '"Choose a day."', a: 'Pick a date in the box. It cannot be before today.' }
      ],
      related: ['care.tell', 'care.ask']
    },

    {
      id: 'care.ask',
      module: 'care',
      title: 'Ask the workshop, and handing over a PC',
      summary: 'Send the workshop a question about a job without leaving your desk; the reply comes back to your list. When a finished PC is collected, mark it handed over.',
      who: 'Ask: anyone on the desk, on open jobs. Mark handed over: anyone with a QC role, or customer success staff. Undoing a hand-over needs a QC lead.',
      anchors: [
        { sel: '#cd-page .cd-side .cd-card-h h3 label[for^="ask-"]', place: 'append' },
        { sel: '#cd-page .cd-story .cd-card-h h3', place: 'append' },
        { sel: '#cd-page .cd-side .cd-card:first-child .cd-card-h h3', place: 'append' }
      ],
      region: ['#cd-page .cd-side', '#cd-page .cd-story'],
      keywords: 'question ask workshop reply handed over collected details what happened tracking link',
      steps: [
        { t: 'Pick the customer and the job. On the right, find **Ask the workshop**.' },
        { t: 'Type the question the customer asked (for example "Is their data safe?") and press **Ask** or `Enter`.' },
        { t: 'It appears on the ticket for the workshop, with a pink "Customer asks" chip on their card. When they answer, the customer jumps up your list with **The workshop answered**.' },
        { t: 'Read the answer, tell the customer, and **Log a call**.' },
        { t: '**Handing over:** when a customer collects a finished PC, open them, press **Mark handed over**, and confirm **Yes, handed over**.', tip: 'A finished PC otherwise stays on the desk for 7 days, then closes as "Finished".' },
        { t: 'To give the customer a tracking link, press **Copy tracking link** under Details and paste it into your message. They open it with the last 4 digits of their phone number.' }
      ],
      signs: [
        { look: { kind: 'chip', tone: 'brand', text: 'Customer asks' }, name: 'Customer asks (on other screens)', means: 'A customer question is waiting on this job for the workshop to answer.' },
        { look: { kind: 'chip', tone: 'muted', text: 'Update promised Fri' }, name: 'Update promised …', means: 'Shown on job cards: the date the desk promised the customer an update. It turns to a warning when that day arrives.' },
        { look: { kind: 'chip', tone: 'muted', text: 'Told 2d ago' }, name: 'Told N ago', means: 'Shown on job cards: when the customer was last told.' },
        { look: { kind: 'text', tone: 'warning', text: 'No reply yet' }, name: 'No reply yet (amber)', means: 'The workshop has not answered this question.' },
        { look: { kind: 'btn', tone: 'ink', text: 'Since you told them' }, name: 'What happened tabs', means: '**Since you told them** shows only what is new to the customer. **Everything** is the whole story. **Step by step** is a table of each step, who did it and how long it took.', match: '#cd-page .cd-tabs button' }
      ],
      problems: [
        { q: '"Saved on the ticket for staff only."', a: 'The server is older, so the question became a staff note. The workshop still sees it; the reply will not come back to your list on its own.' },
        { q: '"Only a finished build can be handed over."', a: 'The build is not finished yet. Check QC.' },
        { q: '"You can\'t change that here."', a: 'Your account has no QC role. Ask a lead to mark it.' }
      ],
      related: ['care.tell', 'qc.list']
    }
  ]);
})();
