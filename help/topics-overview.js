/* Help guides: the Overview (shell.js, overview.css). */
(function () {
  'use strict';
  if (!window.NeoHelp) return;

  window.NeoHelp.addMany([
    {
      id: 'overview.screen',
      module: 'overview',
      title: 'The Overview',
      summary: 'Everything open in the shop on one page: new builds, repairs and warranty parts, **late work first**. The five tiles up top answer "what needs me today?". Click a row to open the ticket.',
      who: 'Leads (rank 3 and up), and anyone with a Service or RMA role. You only see the kinds of work you may open: builds if you can open QC, Service if you have a Service role, RMA if you have an RMA role.',
      screen: 'overview-screen',
      anchors: [{ sel: '#overview-screen > .navbar', place: 'append', big: true }],
      region: ['#overview-screen > .navbar', '#ov-hero', '#ov-tiles', '#ov-list'],
      keywords: 'overview dashboard late tiles hero search filter needs attention everything open finished list rows age spine ball',
      before: [
        'Open **Overview** on the left strip. Leads land here when they sign in.',
        'A **Build** is a machine we are making. A **Service** ticket is one we are fixing. An **RMA** is a part on a warranty claim.'
      ],
      steps: [
        { t: 'Read the greeting card. It gives the date and the day in one line: how many open jobs, how many are late, how many wait on customers, how many are ready to collect.' },
        { t: 'Look at the five tiles. Each has a big number and a line under it. Start with **Late or overdue**.' },
        { t: 'Click a tile to filter the list. **Late or overdue** and **Waiting on a customer** show `Needs attention` (both kinds together). **Waiting on a supplier** and **Ready to collect** show only those jobs. **Open altogether** shows `Everything open`.' },
        { t: 'Or use the filter box at the top right: `Needs attention`, `Everything open`, `Waiting on a supplier`, `Ready to collect`, `Builds only`, `Service only`, `RMA only`, `Including finished`. You only get the choices that fit what you can see.' },
        { t: 'Type in the search box to narrow the list. It looks at the name, the device, the ticket code, the technician and the stage.', tip: 'Pressing Enter in the search box does nothing. Your scanner cannot trigger anything here.' },
        { t: 'Read a row from left to right: coloured spine, type chip, customer and device, stage with whose turn it is, technician, and how long it has been in this state.' },
        { t: 'Click a row to open it. A build opens its ticket form. A Service ticket or RMA part opens its summary on its own board.' },
        { t: 'Press **History** (top right) to look at finished work instead.' }
      ],
      signs: [
        { look: { kind: 'bar', tone: 'danger', text: 'Late or overdue' }, name: 'Tile: Late or overdue', means: 'Open work past its date or past the time it should take. The number is red. Under it: how long the oldest one has sat, or "All on time".', match: '#ov-tiles .ov-tile.t-late' },
        { look: { kind: 'bar', tone: 'warning', text: 'Waiting on a customer' }, name: 'Tile: Waiting on a customer', means: 'The customer has the ball: a quote to approve, a document, or a machine to collect. Under it: the longest wait.', match: '#ov-tiles .ov-tile.t-cust' },
        { look: { kind: 'bar', tone: 'info', text: 'Waiting on a supplier' }, name: 'Tile: Waiting on a supplier', means: 'At a service centre or a supplier: parts on order, a part with the vendor.', match: '#ov-tiles .ov-tile.t-vendor' },
        { look: { kind: 'bar', tone: 'success', text: 'Ready to collect' }, name: 'Tile: Ready to collect', means: 'Done and waiting for the customer. A finished build counts until someone presses **Mark handed over**, for up to 14 days after it finished. The number is green. Under it: "Call them to collect".', match: '#ov-tiles .ov-tile.t-ready' },
        { look: { kind: 'bar', tone: 'brand', text: 'Open altogether' }, name: 'Tile: Open altogether', means: 'All open work you can see, split into builds, service and RMA.', match: '#ov-tiles .ov-tile.t-open' },
        { look: { kind: 'ring', tone: 'brand' }, name: 'Tile with a pink ring', means: 'Selected: the list below shows the jobs of this tile. **Late or overdue** wears it for "Needs attention".', match: '#ov-tiles .ov-tile.sel' },
        { look: { kind: 'text', tone: 'brand', text: 'ネオ東京' }, name: 'Red stamp on the greeting card', means: 'The Neo Tokyo seal. Decoration only.', match: '.ov2-hanko' },
        { look: { kind: 'text', tone: 'danger', text: '12 shown · 3 late' }, name: 'Red count at the top', means: 'How many rows are shown, and how many are late. It turns red when at least one is late.', match: '#ov-stat.has-breach' },
        { look: { kind: 'bar', tone: 'info' }, name: 'Blue spine = a build', means: 'The thin bar on the left edge of a row. Blue is a new PC build.', match: '#ov-list .ov-row.k-build .ov-spine' },
        { look: { kind: 'bar', tone: 'brand' }, name: 'Pink spine = a Service ticket', means: 'Pink (your accent colour) is a repair, visit or remote help.', match: '#ov-list .ov-row.k-service .ov-spine' },
        { look: { kind: 'bar', tone: 'warning' }, name: 'Amber spine = an RMA part', means: 'A part on a warranty claim.', match: '#ov-list .ov-row.k-rma .ov-spine' },
        { look: { kind: 'bar', tone: 'danger' }, name: 'Red spine and red tint = late', means: 'This row is late. The spine turns red whatever the kind, and the row fades red from the left.', match: '#ov-list .ov-row.is-late .ov-spine, #ov-list .ov-row.is-late' },
        { look: { kind: 'chip', tone: 'info', text: 'BUILD' }, name: 'Chip: BUILD', means: 'A machine we are making. Click opens its build ticket.', match: '#ov-list .k-build .ov-chip' },
        { look: { kind: 'chip', tone: 'brand', text: 'SERVICE' }, name: 'Chip: SERVICE', means: 'A ticket we are fixing. Click opens its summary on the Service board.', match: '#ov-list .k-service .ov-chip' },
        { look: { kind: 'chip', tone: 'warning', text: 'RMA' }, name: 'Chip: RMA', means: 'A warranty part. Click opens its summary on the RMA board.', match: '#ov-list .k-rma .ov-chip' },
        { look: { kind: 'chip', tone: 'success', text: 'With us' }, name: 'Pill: With us (teal)', means: 'The shop has the next move.', match: '#ov-list .ov-ball-shop' },
        { look: { kind: 'chip', tone: 'warning', text: 'Waiting on customer' }, name: 'Pill: Waiting on customer (amber)', means: 'The customer has the next move.', match: '#ov-list .ov-ball-customer' },
        { look: { kind: 'chip', tone: 'violet', text: 'Waiting on Asus' }, name: 'Pill: Waiting on a supplier (violet)', means: 'Somebody outside has the part: a vendor, a brand or a courier. Might read "With the courier" or "Waiting on a third party".', match: '#ov-list .ov-ball-third_party' },
        { look: { kind: 'chip', tone: 'muted', text: 'Closed' }, name: 'Pill: Closed / Finished (grey)', means: 'Nothing left to do.', match: '#ov-list .ov-ball-nobody' },
        { look: { kind: 'text', tone: 'muted', text: 'Waiting on a part from…' }, name: 'Small grey line under the stage', means: 'A Service ticket that is parked on a warranty part says why, in words.', match: '#ov-list .ov-why' },
        { look: { kind: 'text', tone: 'ink', text: '2.5d' }, name: 'Number on the right with "IN STATE"', means: 'How long the job has sat in its current state. Under a day it is hours (`5h`). Then days with one decimal (`2.5d`). From ten days, whole days (`14d`).', match: '#ov-list .ov-age' },
        { look: { kind: 'text', tone: 'danger', text: '6d late' }, name: 'Red number with "LATE"', means: 'The same time, but the job is late.', match: '#ov-list .ov-row.is-late .ov-age' }
      ],
      tips: [
        'The page refreshes itself when anything changes, and every minute so the ages keep counting.',
        'A **late** build is one past its deadline. A build due within 24 hours is not late yet: it shows under **Due soon**. A late Service ticket or RMA part has missed a date we gave, or has sat longer than its step should take.',
        'Late rows come first, then the oldest.'
      ],
      problems: [
        { q: '"Nothing matches. Try a different filter."', a: 'Clear the search box, or switch the filter to `Everything open`.' },
        { q: '"Loading…"', a: 'Service and RMA are still loading. Builds show first. Wait a moment.' },
        { q: '"There is nothing here you have access to."', a: 'Your roles do not include builds, Service or RMA. Ask a lead.' },
        { q: 'A red message: "Could not load service and RMA work"', a: 'Check the internet and press another screen on the left strip, then come back.' },
        { q: 'A kind of work is missing', a: 'You have no role for it. Builds need QC access, Service needs a Service role, RMA needs an RMA role.' }
      ],
      related: ['overview.pipes', 'overview.team', 'start.colours', 'acct.history']
    },

    {
      id: 'overview.pipes',
      module: 'overview',
      title: 'Where the work is',
      summary: 'A row of bars for each board: one bar per **step**, as tall as the number of jobs at that step. A red hatched patch at the bottom of a bar means some of those jobs are late.',
      who: 'Anyone who can open the Overview, for the boards they can see.',
      anchors: [{ sel: '#ov-pipes-h', place: 'append', small: true }],
      region: ['#ov-pipes'],
      keywords: 'pipeline boards steps bars where the work is service in the shop on-site remote rma builds',
      steps: [
        { t: 'Find the board you care about: `Service · In the shop`, `Service · On-site and remote`, `RMA · warranty parts`, or `Builds`.' },
        { t: 'Read the header on the right: `N open`, and in red `M late` if any.' },
        { t: 'Read the bars from left to right. That is the order the work moves in. The number is under each bar and the step name under that.' },
        { t: 'Hover a bar for its full text, such as "Repair: 4, 1 late".' },
        { t: 'Click the board to open it: Service, RMA or QC.' }
      ],
      signs: [
        { look: { kind: 'bar', tone: 'brand' }, name: 'Pink bar', means: 'Jobs at this step. The busiest step is the tallest.', match: '.ov2-pc-fill' },
        { look: { kind: 'bar', tone: 'danger' }, name: 'Red hatched patch at the bottom of a bar', means: 'How many of the jobs at this step are late.', match: '.ov2-pc-late' },
        { look: { kind: 'bar', tone: 'muted' }, name: 'Faint grey bar with a grey 0', means: 'Nobody at this step.', match: '.ov2-pc.is-empty' },
        { look: { kind: 'text', tone: 'danger', text: '2 late' }, name: 'Red "late" count in the board header', means: 'The total late across the whole board.', match: '.ov2-pipe-n .ov2-late' }
      ],
      tips: [
        'Service in the shop has six steps: Received, Diagnosing, Quote, Repair, Testing, Ready.',
        'On-site and remote has five: To book, Booked, On the way, Working, Done. It only shows when there is open work of that kind.',
        'RMA has eight steps, from Ticket created to Completed. Builds have five: Pending, Awaiting parts, Building, Awaiting QC, QC testing.',
        'On the Builds board, a bar is marked late when a build is past its deadline: the same rule as the tiles and the list.'
      ],
      related: ['overview.screen', 'overview.team']
    },

    {
      id: 'overview.team',
      module: 'overview',
      title: 'Due soon and the team\'s load',
      summary: '**Due soon** lists what is promised, booked or waiting to be collected in the next two days. **Team** shows how much open work each person holds.',
      who: 'Anyone who can open the Overview.',
      anchors: [
        { sel: '#ov-due-h', place: 'append', small: true },
        { sel: '#ov-team-h', place: 'append', small: true }
      ],
      region: ['#ov-due', '#ov-team'],
      keywords: 'due soon promised visit collect next two days team load technician nobody yet unassigned',
      steps: [
        { t: 'Look at **Due soon** first thing in the morning. It lists visits, remote sessions, promised dates, parts to collect from a service centre, and builds due. Up to eight, nearest first.' },
        { t: 'Read the time on the left. It says `Today 3 pm`, `Tomorrow 10:30 am`, `Yesterday`, or a date. `Overdue` means it has already passed.' },
        { t: 'Click an item to open that ticket.' },
        { t: 'Look at **Team** to see who is carrying what. Each person has a count, a bar, and a short line such as `2 service · 1 RMA · 3 builds`.' },
        { t: 'Look for **Nobody yet**. That is work with no technician. A lead can assign it.' }
      ],
      signs: [
        { look: { kind: 'text', tone: 'brand', text: 'Today 3 pm' }, name: 'Time on a Due soon item', means: 'When it is due. Pink means still ahead of us.', match: '.ov2-due-i .ov2-due-t' },
        { look: { kind: 'text', tone: 'danger', text: 'Overdue' }, name: 'Red time on a Due soon item', means: 'The time has passed and nobody has dealt with it.', match: '.ov2-due-i.is-past .ov2-due-t' },
        { look: { kind: 'icon', tone: 'brand', text: 'AK' }, name: 'Pink round avatar', means: 'A person. Two letters from their name.', match: '.ov2-tm:not(.is-none) .ov2-av' },
        { look: { kind: 'icon', tone: 'muted', text: '?' }, name: 'Grey avatar with ?', means: 'Nobody yet. These jobs are not assigned.', match: '.ov2-tm.is-none .ov2-av' },
        { look: { kind: 'bar', tone: 'brand' }, name: 'Thin bar under a name', means: 'How much open work they have compared with the busiest person.', match: '.ov2-tm-bar' },
        { look: { kind: 'text', tone: 'danger', text: '2 late' }, name: 'Red "late" under a person\'s number', means: 'Some of the open jobs they hold are late.', match: '.ov2-tm-c .ov2-late' }
      ],
      tips: [
        'The Team list shows the ten people with the most open work.',
        'A visit that was booked in the last day still shows, with its time, even if it has just passed.'
      ],
      problems: [
        { q: '"Nothing due in the next two days."', a: 'Nothing has a promised date, booked visit, or collection date in the next 48 hours.' }
      ],
      related: ['overview.screen', 'overview.pipes']
    }
  ]);
})();
