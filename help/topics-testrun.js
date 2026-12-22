/* Help guides: the Bench board, Neo Forge and testing a PC (app.js testing console, neo-forge.js, print-render.js, qc-bench.js). */
(function () {
  'use strict';
  if (!window.NeoHelp) return;

  NeoHelp.addMany([
    {
      id: 'bench.board',
      module: 'bench',
      title: 'The Bench board (My Bench)',
      summary: 'The list of builds you can test. Click a build\'s card to open the testing console for it. A build that still has checks to tick is greyed out and locked.',
      who: 'Anyone with a Builds role (desk, technician or lead), or tier 2 and up. Technicians see only the builds given to them. The Builds desk, leads and tier 3 and up see every active build on the floor.',
      screen: 'client-welcome-screen',
      anchors: [{ sel: '#client-welcome-screen > header.navbar', place: 'append', big: true }],
      region: ['#client-welcome-screen .bench-head', '#bench-grid', '#bench-empty'],
      keywords: 'my bench testing client board cards build locked lock stage queued assembly ready deadline',
      before: [
        'The bench opens a build only when its checks are ticked in the build form: the five assembly checks, the four physical checks, Windows activated, Drivers installed, BIOS updated and the Wi-Fi antenna.',
        'USB, video and audio are not on that list. The bench\'s own port tests tick those.'
      ],
      steps: [
        { t: 'Open **Bench** on the left supertab. Technicians land here when they sign in.' },
        { t: 'Find the build. Type in the search box (customer, #id, CPU or GPU) or look through the cards.', tip: 'The number under **ASSIGNED** is how many cards you can see.' },
        { t: 'Read the card: the stage word, the build code, the customer, the CPU and GPU, the **Build** and **QC** bars, and the deadline.' },
        { t: 'If the card shows `🔒 N checks to tick`, open the build form and tick what the card lists under "Tick first". Then press **↻ Refresh**.' },
        { t: 'Click the card. The testing console opens for that build.', tip: 'If the card is locked, a message tells you which checks are missing instead of opening it.' }
      ],
      signs: [
        { look: { kind: 'text', tone: 'ink', text: 'Queued' }, name: 'Stage: Queued', means: 'The build is waiting in the queue. Nobody has been given it yet.', match: '#bench-grid .bench-stage' },
        { look: { kind: 'text', tone: 'ink', text: 'Assembly' }, name: 'Stage: Assembly', means: 'The Build bar is under 100%. The PC is still being put together.', match: '#bench-grid .bench-stage' },
        { look: { kind: 'text', tone: 'ink', text: 'QC & Testing' }, name: 'Stage: QC & Testing', means: 'Building is done and the QC bar is under 100%. This is the one to test.', match: '#bench-grid .bench-stage' },
        { look: { kind: 'text', tone: 'ink', text: 'Sign-off due' }, name: 'Stage: Sign-off due', means: 'Both bars are at 100%, but the stress test is not signed off yet. Finish testing and sign off.', match: '#bench-grid .bench-stage' },
        { look: { kind: 'text', tone: 'success', text: 'Ready' }, name: 'Stage: Ready', means: 'Both bars are at 100% and the stress test is signed off.', match: '#bench-grid .bench-stage' },
        { look: { kind: 'bar', tone: 'info', text: 'Build 80%' }, name: 'Build bar', means: 'How much of the assembly checklist is ticked.', match: '#bench-grid .bench-bar:first-child .bench-track' },
        { look: { kind: 'bar', tone: 'brand', text: 'QC 40%' }, name: 'QC bar', means: 'How much of the QC checklist is ticked.', match: '#bench-grid .bench-track i.qc' },
        { look: { kind: 'text', tone: 'danger', text: '📅 Overdue 2d' }, name: 'Deadline in red', means: 'The deadline has passed. `Overdue` alone means less than a day ago.', match: '#bench-grid .bench-deadline.risk-overdue' },
        { look: { kind: 'text', tone: 'warning', text: '📅 Due today' }, name: 'Deadline in amber', means: 'Less than 24 hours left: due today, or tomorrow (`1 day left`).', match: '#bench-grid .bench-deadline.risk-soon' },
        { look: { kind: 'dot', tone: 'danger' }, name: 'Red strip on the edge of a card', means: 'Due in the next 24 hours.', match: '#bench-grid .bench-card.urgent' },
        { look: { kind: 'chip', tone: 'muted', text: '🔒 3 checks to tick' }, name: 'Locked build', means: 'The card is grey and cannot be opened. The line under it, "Tick first: …", names the checks that are missing.', match: '#bench-grid .bench-card.is-locked, #bench-grid .bench-lock, #bench-grid .bench-lock-list' },
        { look: { kind: 'btn', tone: 'brand', text: 'Open bench →' }, name: 'Open bench', means: 'This build is ready to open. Click the card.', match: '#bench-grid .bench-go' },
        { look: { kind: 'icon', tone: 'muted', text: '🧰' }, name: 'Toolbox: No builds on your bench', means: 'Nothing is given to you right now. When the Builds desk gives you a build it appears here by itself.', match: '#bench-empty' },
        { look: { kind: 'icon', tone: 'ink', text: '⚗' }, name: 'Bench icon (left supertab)', means: 'Opens this board.', match: '#app-rail .rail-item[data-section="bench"]' },
        { look: { kind: 'btn', tone: 'ink', text: 'Neo Forge' }, name: 'Neo Forge button', means: 'Jumps to Neo Forge under the build cards, to test one part of this PC. On My Bench the results are shown, not saved to a build.', match: '#btn-bench-forge' }
      ],
      tips: [
        'The board is the same list the Builds desk gives out from. If a build is missing, ask the desk whether it was given to you.',
        'A build in the dropdown on the console shows the same lock: `🔒` in front, and it cannot be picked.'
      ],
      problems: [
        { q: 'The card will not open and shows a lock', a: 'Open the build form and tick the checks it names. They are checked by a person, so the bench cannot tick them for you.' },
        { q: 'My build is not on the board', a: 'Technicians see only builds assigned to them. Ask the Builds desk. Press **↻ Refresh** after they give it to you.' }
      ],
      related: ['testrun.start', 'bench.forge', 'qc.list', 'qc.finish']
    },

    {
      id: 'bench.probe',
      module: 'bench',
      title: 'Neo Probe: test a PC from your desk',
      summary: 'Run the bench tests on a customer\'s PC without installing Neo Service there or signing in. Neo Probe runs from a USB stick on that PC, and you run everything from your own testing console.',
      who: 'The Builds team (desk, technician or lead). Only the person who connected a probe, or a Builds lead, can use it.',
      screen: ['client-screen'],
      region: ['#probe-strip'],
      keywords: 'probe neo probe remote usb stick customer pc code connect disconnect testing on this pc faceless case port continue for them',
      before: [
        'You need a probe stick. Make one in **Settings** → **Updates & about** → **Neo Probe**.',
        'The PC needs internet (it is needed for Windows activation and drivers anyway).'
      ],
      steps: [
        { t: 'At the customer\'s PC: plug in the stick, open it, double-click **Start Neo Probe** and press **Yes** when Windows asks. Nothing is installed and nobody signs in. A 6-character code appears on its screen.' },
        { t: 'At your desk: open the build in the testing console and press **Connect a probe** in the "Testing on" strip at the top.' },
        { t: 'Pick the probe whose code is on that PC\'s screen. Each one is checked against the build: green means its parts match, amber names the parts that differ.', tip: 'Connect only the PC that is this build. A probe on the wrong PC would put its results on the wrong build.' },
        { t: 'Run the checks and the stability test as usual. The console, temperatures and results come from the probe\'s PC, and are saved on the build as always.' },
        { t: 'For the case ports, press **Test** on a port. The person at that PC follows the steps on Neo Probe\'s screen (unplug, plug in, wait) and you see each step here.', tip: 'If they cannot reach the screen, press **Continue for them**. The test pendrive has to be at that PC.' },
        { t: 'When you are done, press **Disconnect**. Neo Probe closes itself on that PC and removes what it put there.' }
      ],
      signs: [
        { look: { kind: 'chip', tone: 'muted', text: 'Testing on: This PC' }, name: 'Testing on: This PC', means: 'No probe is connected. The tests run on the PC this app is open on, as before.', match: '#probe-strip .pb-strip' },
        { look: { kind: 'chip', tone: 'success', text: 'Online · 2 s ago' }, name: 'Online', means: 'The probe answered a moment ago. The tests run on its PC.', match: '#probe-strip .pb-pill.ok' },
        { look: { kind: 'chip', tone: 'warning', text: 'No contact' }, name: 'No contact', means: 'The probe has not answered for over 30 seconds. Check that the PC is on and has internet. A test already running carries on there, and its results arrive when it is back.', match: '#probe-strip .pb-pill.warn' },
        { look: { kind: 'btn', tone: 'danger', text: 'Stop the test' }, name: 'Stop the test', means: 'Stops the test running on the probe\'s PC.', match: '#probe-strip [data-probe-stop]' }
      ],
      tips: [
        'Neo Forge runs over the probe too: with a probe connected, every Forge test in the build\'s console runs on that PC and saves on the build.',
        'A quick check with no build: on My Bench, press Connect a probe in the "Testing on" strip above Neo Forge. Neo Forge and the parts checks then test that PC; the results are shown, not saved. The stability test needs a build.',
        'Case ports need a build, so a quick check from My Bench has none. They also wait until a stability or Neo Forge test on that PC has finished.',
        'A case port test does not carry on without you: opening another build or leaving the console cancels it, and the port keeps the result it had.',
        'Moving to another build or screen does not stop a test on the probe. Open the build again to see it finish; its results are saved then.',
        'Closing Neo Probe on that PC (Stop and close) ends the connection too.'
      ],
      problems: [
        { q: 'No probes in the list', a: 'Check that Neo Probe is open on that PC and shows a code, and that the PC has internet. The list updates every few seconds.' },
        { q: 'A port "was not tested"', a: 'Nobody pressed Continue for 5 minutes, the test was cancelled, or another test was started. The port keeps the result it had. Press **Test** again.' },
        { q: '"Neo Probe on that PC is an older version"', a: 'Plug the stick into your own PC and press **Update stick** in **Settings** → **Updates & about** → **Neo Probe**. Then open it on that PC and connect again.' },
        { q: 'Windows shows a blue warning', a: 'Press **More info**, then **Run anyway**. Windows shows it for programs it does not know yet.' },
        { q: 'The probe\'s parts do not match the build', a: 'You may be on the wrong PC, or the build form has the wrong parts. Check both before connecting.' }
      ],
      related: ['bench.forge', 'testrun.start', 'acct.settings.probe']
    },

    {
      id: 'bench.forge',
      module: 'bench',
      title: 'Neo Forge: test one part at a time',
      summary: 'Use it when the full stress test leaves a doubt: a hot CPU, a GPU that glitches, RAM that crashes, an SSD that slows down. It runs one tool on one part, and saves the result on the build. With no build picked it tests this PC and only shows the result.',
      who: 'Anyone who can open the Bench. One test runs at a time on a PC.',
      screen: ['client-screen', 'client-welcome-screen'],
      anchors: [{ sel: '#neo-forge .nf-head', place: 'append' }],
      region: ['#neo-forge'],
      keywords: 'forge neo forge part cpu gpu ram ssd furmark prime95 cinebench inferno vram sustained write idle',
      before: [
        'Where it is: **Bench** on the left supertab. Neo Forge is on My Bench under the build cards, whether there are builds or not (**Neo Forge** at the top jumps to it). It is also in every build\'s console, under "Stress & Benchmark".',
        'On My Bench it tests this PC, or a probe you connect there with no build: the result is shown, not saved. In a build\'s console the result is saved on that build, and runs on the build\'s probe when one is connected.',
        'Run it on the build\'s own PC. The same "Is this the right PC?" check as the stress test runs before a long test.'
      ],
      steps: [
        { t: 'Pick a part tab: `CPU`, `GPU`, `RAM`, `SSD` or `Whole PC`. The small number on a tab is how many results that part already has on this build.' },
        { t: 'Read what the test does, then set its options (time, size or drive) in the dropdowns on the right.' },
        { t: 'Press **Run**. The quick tests have **Check** instead and finish in seconds.' },
        { t: 'Watch the live panel: time so far and total, a progress bar, the CPU and GPU temperature, and a log. Press **Stop** to end it early.', tip: 'Do not use the PC while a test runs. It would change the result.' },
        { t: 'When it ends you get a message and the result is saved on the build. It is listed under "Results on this build". Press **Show all** to see older ones.' }
      ],
      signs: [
        { look: { kind: 'chip', tone: 'success', text: 'Passed' }, name: 'Passed', means: 'The test ran for the full time and found nothing wrong.', match: '#neo-forge .nf-chip.is-ok' },
        { look: { kind: 'chip', tone: 'info', text: 'Measured' }, name: 'Measured', means: 'A number test with no pass line: Cinebench score, SSD speed, idle temperatures, sustained write. Read the number.', match: '#neo-forge .nf-chip.is-info' },
        { look: { kind: 'chip', tone: 'warning', text: 'Check' }, name: 'Check', means: 'It worked, but look closer: the CPU reached 95 °C or the GPU 90 °C, idle temperature was 60 °C or more, a drive health warning, or sustained write dropped 60% or more.', match: '#neo-forge .nf-chip.is-warn' },
        { look: { kind: 'chip', tone: 'danger', text: 'Failed' }, name: 'Failed', means: 'Errors were found, the tool closed early, or a tool or drive was missing. The summary says why.', match: '#neo-forge .nf-chip.is-bad' },
        { look: { kind: 'chip', tone: 'muted', text: 'Stopped' }, name: 'Stopped', means: 'Someone pressed **Stop**, or the app stopped while it ran.', match: '#neo-forge .nf-chip.is-muted' },
        { look: { kind: 'chip', tone: 'muted', text: 'quick' }, name: 'quick tag', means: 'A check that takes seconds: SSD Health check and Idle temperatures.', match: '#neo-forge .nf-quick' },
        { look: { kind: 'dot', tone: 'brand' }, name: 'Pulsing pink dot', means: 'A Neo Forge test is running now.', match: '#neo-forge .nf-live-dot' },
        { look: { kind: 'bar', tone: 'brand', text: '0:42 / 5:00' }, name: 'Progress bar and time', means: 'Time so far out of the time you chose. A full, moving bar means the test has no set length.', match: '#nf-bar, #nf-live-time' },
        { look: { kind: 'chip', tone: 'brand', text: 'No build picked' }, name: 'No build picked', means: 'The tests run on this PC and the results are not saved to any build. Pick a build at the top of the console to save them.', match: '#neo-forge .nf-pick, #neo-forge .nf-count' }
      ],
      tips: [
        'The tests, in plain words: **Cinebench** draws a picture with every CPU core and gives a speed score. **Prime95** does heavy maths to find a CPU or RAM that makes mistakes. **FurMark** burns the graphics card to test heat and stability. **SSD speed** reads and writes a test file to time the drive.',
        '**CPU:** Cinebench R23 all cores or one core (about 10 minutes); Prime95 Smallest FFTs, Small FFTs (the most heat) and Blend (CPU and RAM together).',
        '**GPU:** FurMark donut or knot, with OpenGL or Vulkan (2 to 60 minutes); Video memory test (fills 2 to 24 GB and checks it).',
        '**RAM:** Neo RAM sweep (writes a pattern over 50, 65 or 80% of RAM and reads it back); Prime95 Large FFTs (heavy CPU to RAM traffic).',
        '**SSD:** Health check; Speed test on every SSD (about 2 minutes a drive); Sustained write (writes without a break and measures every 30 seconds, to show a full cache or overheating).',
        '**Whole PC:** Idle temperatures (20 seconds at rest); Neo Inferno (Prime95 and FurMark together, the most heat the cooling and power supply will see).',
        'Every result also prints on the QC report, under "When Each Test Ran".'
      ],
      problems: [
        { q: '"A test is already running on this PC. Neo Service reconnected to it."', a: 'One test at a time. The live panel shows the one that is running. Wait for it, or press **Stop**.' },
        { q: '"Cinebench is not installed on this PC." (or Prime95, FurMark, DiskSpd)', a: 'The test tools are missing on this PC. Ask the developer to install them.' },
        { q: 'Failed: "FurMark closed after … min — the graphics driver may have crashed."', a: 'Update or reinstall the graphics driver, then run it again.' },
        { q: 'Idle temperatures: "No temperature sensor could be read"', a: 'Neo Service needs to run as administrator for the sensors.' },
        { q: '"The result could not be saved"', a: 'Check the internet. The test itself finished; run **Sync & Save** on the console after.' }
      ],
      related: ['testrun.stress', 'testrun.report', 'testrun.recover']
    },

    {
      id: 'testrun.start',
      module: 'testrun',
      title: 'Starting a test on the build PC',
      summary: 'The testing console measures the PC it is running on. Open the build on the bench, let it read the PC, and make sure it is the right PC before you run anything.',
      who: 'Anyone who can open the Bench. "Test on this PC" shows for the build\'s own technician, and for the Builds desk, leads and tier 3 and up, while the build is not finished.',
      screen: 'client-screen',
      anchors: [{ sel: '#client-screen > header.navbar', place: 'append', big: true }],
      region: ['#client-screen > header.navbar', '#client-screen .bc-hero'],
      keywords: 'testing console client test on this pc same pc right pc connected build ticket id refresh start run bench',
      before: [
        'Do this on the build PC itself. The tests measure the machine Neo Service is running on.',
        'The build must have its checklist ticked (see the Bench board guide). Sign in as an administrator so the sensors can be read.'
      ],
      steps: [
        { t: 'Open the build: click its card on the Bench board, or press **🧪 Test on this PC** in the build form.', tip: 'If the form has unsaved changes you are asked to save them first, so nothing you typed is lost.' },
        { t: 'The console opens with the build under **Connected build**. You can also pick another from the dropdown, or type its code in the box (for example `#AB12CD`).' },
        { t: 'Wait a moment. The console reads this PC by itself and checks it against the invoice. A message says if it matches.' },
        { t: 'Go through the specification rows, the Windows check and the port tests (see the next guides).' },
        { t: 'Press **▶ Run Stability Test** (or Throttle or Extreme). First, **Is this the right PC?** may appear.' },
        { t: 'If the dialog appears, read the lines. If this really is the build\'s PC, press **Run anyway**. If not, cancel, and open the correct build or move to the correct PC.', tip: 'It compares the processor and graphics card model numbers. If it cannot tell, it lets you go on.' },
        { t: 'When done press **💾 Sync & Save**, or **← My Bench** to go back to the board.' }
      ],
      signs: [
        { look: { kind: 'btn', tone: 'ink', text: '🧪 Test on this PC' }, name: 'Test on this PC (build form)', means: 'Opens the testing console for this build. Run it on the build PC. A build that is still locked stays in its form, and a message says which checks to tick.', match: '#btn-tech-test' },
        { look: { kind: 'btn', tone: 'ink', text: '🔄 Refresh Tickets' }, name: 'Refresh Tickets', means: 'Reloads the list of builds in the dropdown and re-reads the chosen build.', match: '#btn-client-refresh' },
        { look: { kind: 'btn', tone: 'ink', text: '← My Bench' }, name: 'My Bench', means: 'Back to the board. A running test keeps going.', match: '#btn-client-exit' },
        { look: { kind: 'chip', tone: 'muted', text: '🔒 [BUILD] Name' }, name: 'Locked build in the dropdown', means: 'Greyed out and cannot be picked until its checks are ticked in the build form.', match: '#client-ticket-select' },
        { look: { kind: 'text', tone: 'ink', text: '#AB12CD' }, name: 'Ticket ID box', means: 'Type the last letters of the build code. The matching build is selected.', match: '#client-ticket-input' },
        { look: { kind: 'text', tone: 'warning', text: '🔍 Checking this PC…' }, name: 'Checking this PC', means: 'The run button is comparing this PC with the build before it starts.', match: '#btn-run-auto-diagnostics' },
        { look: { kind: 'text', tone: 'danger', text: 'Is this the right PC?' }, name: 'Same-PC dialog', means: 'This PC\'s processor or graphics card does not look like the build\'s. **Run anyway** saves the results on that build. Cancel to stop.' }
      ],
      problems: [
        { q: 'A message says "This PC does not match the invoice"', a: 'Check you opened the right build and that this is the build PC. If a part really was swapped, note it and tell the Builds desk.' },
        { q: '"Save the build first, then test it." or "Save your changes to this build first, then test it."', a: 'Save the build form, then press **🧪 Test on this PC** again.' },
        { q: 'Everything is grey and no button works', a: 'No build is chosen. Pick one under **Connected build**.' }
      ],
      related: ['bench.board', 'testrun.specs', 'testrun.stress', 'testrun.signoff', 'qc.list']
    },

    {
      id: 'testrun.specs',
      module: 'testrun',
      title: 'Checking the parts, Windows and ports',
      summary: 'The left side of the console compares the invoice with what this PC reports, checks Windows activation, and proves the ports on the case really work.',
      who: 'Anyone who can open the testing console.',
      screen: 'client-screen',
      anchors: [
        { sel: '#client-screen .bc-specs > h3', place: 'append' },
        { sel: '#client-screen .bc-win > h4', place: 'append' },
        { sel: '#portcert-card .portcert-title', place: 'append' }
      ],
      region: ['#client-screen .bc-side'],
      keywords: 'specification verification target detected auto detect mobo cpu gpu ram ssd cooler psu case windows activation key ports usb case port certification front panel scan',
      steps: [
        { t: 'Look at each row. **Target** is what the invoice says. **Detected** is what this PC reports. The chip on the right is the verdict.' },
        { t: 'If a row says `awaiting detect`, press **🔍 Auto-Detect Local Specs**.' },
        { t: 'Look at the Cooler, PSU and Case with your own eyes, then tick **Physically verified by technician** for each. Windows cannot see these.' },
        { t: 'Read the banner under the button. Fix anything red before you test.' },
        { t: 'Press **🛡️ Check Windows Activation State**. Green `🛡️ Activated` is what you want.', tip: 'If Windows keeps only a generic key, you are asked to type the key you used. It is checked against the last 5 characters Windows holds. Green means it matches.' },
        { t: 'Press **Scan Ports** to list what Windows recognises: USB controllers, video outputs and audio. A display output it finds ticks **Video**. **USB** and **Audio** are ticked only by the port tests below, so a failed port stays failed.' },
        { t: 'In **Case Port Certification**, choose the **Front panel** layout of this cabinet. Then press **Test** on each port and follow the steps.' },
        { t: 'For a USB or Type-C port: unplug the test pendrive, press **Continue**, then plug it into that exact port. The app writes and reads back 48 MB. For a jack, plug in headphones when asked.', tip: 'The pendrive needs at least 64 MB free. You have 60 seconds to plug in.' },
        { t: 'Repeat for every port. The pill at the top shows `N / M certified`. Press **Done** when a test finishes, or **Cancel** to stop.' }
      ],
      signs: [
        { look: { kind: 'chip', tone: 'success', text: '✓ match' }, name: 'Chip: match', means: 'The name matches the invoice, or the RAM sticks match in number and size.', match: '#client-screen .sv-chip.match' },
        { look: { kind: 'chip', tone: '#14b8a6', text: '✓ size 32 GB' }, name: 'Chip: size / model', means: 'The name did not match but the size (RAM, SSD) or the model number (GPU, motherboard) did. A weaker proof. Also `♻ customer part`: a part the customer brought, which is not judged.', match: '#client-screen .sv-chip.size' },
        { look: { kind: 'chip', tone: 'success', text: '✓ verified' }, name: 'Chip: physical', means: 'You ticked the box for Cooler, PSU or Case.', match: '#client-screen .sv-chip.physical' },
        { look: { kind: 'chip', tone: 'danger', text: '✗ mismatch' }, name: 'Chip: mismatch', means: 'This PC reports a different part. Also `✗ DDR gen` (wrong RAM generation) and `✗ … found` (wrong RAM stick count or size).', match: '#client-screen .sv-chip.mismatch' },
        { look: { kind: 'chip', tone: 'warning', text: 'not detected' }, name: 'Chip: not detected', means: 'This PC did not report the part. Check it by eye.', match: '#client-screen .sv-chip.unknown' },
        { look: { kind: 'chip', tone: 'muted', text: 'awaiting detect' }, name: 'Chip: awaiting detect / tick when checked', means: 'Not read yet, or a physical box not ticked yet. A plain `·` or `—` means there is nothing to check.', match: '#client-screen .sv-chip.pending' },
        { look: { kind: 'text', tone: 'danger', text: '⚠️ Specs Verification: MISMATCH' }, name: 'Banner: red', means: 'One or more parts do not match. The parts are listed.', match: '#specs-match-status' },
        { look: { kind: 'text', tone: 'warning', text: '⏳ Verification in progress' }, name: 'Banner: amber', means: 'Not finished: run Auto-Detect or tick the physical boxes.', match: '#specs-match-status' },
        { look: { kind: 'text', tone: 'success', text: '✅ Specs Verification: MATCH SUCCESS' }, name: 'Banner: green', means: 'Everything matches.', match: '#specs-match-status' },
        { look: { kind: 'text', tone: 'violet', text: '🔓 manually overridden' }, name: 'Banner: purple', means: 'A technician forced the check to pass for this build. It is written in the history of the build and in the test record of its QC report. Press Ctrl+Alt+G again to take it back.', match: '#specs-match-status' },
        { look: { kind: 'chip', tone: 'success', text: '🛡️ Activated' }, name: 'Windows: Activated', means: 'Windows is activated. Saving ticks "Windows activated" on the build.', match: '#client-win-status .badge' },
        { look: { kind: 'chip', tone: 'danger', text: '⚠️ Not Activated' }, name: 'Windows: Not Activated', means: 'Activate Windows. Saving unticks "Windows activated".', match: '#client-win-status .badge' },
        { look: { kind: 'chip', tone: 'muted', text: 'Unverified' }, name: 'Windows: Unverified', means: 'Not checked yet.', match: '#client-win-status .badge' },
        { look: { kind: 'chip', tone: 'success', text: '2 USB · 1 video · 3 audio' }, name: 'Scan pill', means: 'Counts of what Windows recognised. `Not scanned` and `Scan failed` are grey.', match: '#badge-port-enum' },
        { look: { kind: 'chip', tone: 'success', text: 'Working' }, name: 'Port: working', means: 'Data was written and read back through this port, or the jack detected the plug. Green edge on the row.', match: '#portcert-case-list .portcert-chip.pass, #portcert-case-list .portcert-row.pass' },
        { look: { kind: 'chip', tone: 'danger', text: 'Failed' }, name: 'Port: failed', means: 'Nothing appeared in 60 seconds, the device did not start, or the data did not copy. The row says what to check. Red edge.', match: '#portcert-case-list .portcert-chip.fail, #portcert-case-list .portcert-row.fail' },
        { look: { kind: 'chip', tone: 'muted', text: 'Not tested' }, name: 'Port: not tested', means: 'Press **Test**. It reads `Testing` while its test runs.', match: '#portcert-case-list .portcert-chip.untested' },
        { look: { kind: 'chip', tone: 'warning', text: '1 / 3 certified' }, name: 'Certified count', means: 'Turns green when every port has passed.', match: '#portcert-summary' },
        { look: { kind: 'icon', tone: 'ink', svg: '<path d="M12 22v-5"/><path d="M9 8V2"/><path d="M15 8V2"/><path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z"/>' }, name: 'Port icons', means: 'The kind of port: a plug is USB-A, a flat connector is USB-C, then headphones, a microphone, and a memory card for a card reader.', match: '#portcert-case-list .portcert-icon' },
        { look: { kind: 'bar', tone: 'brand', text: 'Step 2' }, name: 'Port test progress bar', means: 'Shows how far the guided test has got.', match: '#portcert-runner-fill' }
      ],
      tips: [
        'Case ports are separate on purpose. Windows can see a USB controller but cannot tell a front socket from a back one, so you prove each front port with a drive.',
        '"rear port?" on the report means Windows listed the socket you used on the back panel. Test again with the drive in the front port.',
        'The USB, video and audio ticks on the build come only from proof: every tested USB port passing, the jack passing, a display seen. A failed port un-ticks it.',
        'Changing the **Front panel** layout after testing clears the port results on this build, so you are asked first.'
      ],
      problems: [
        { q: 'A part shows `✗ mismatch` but it looks right', a: 'The invoice name and the hardware name can differ a lot. Check the model number by eye. If the part is correct, tell your lead; do not change the invoice yourself.' },
        { q: 'Port test: "Nothing appeared within 60 s"', a: 'Check the front-panel cable on the motherboard header, and that the drive is in the port you named. Test it again.' },
        { q: 'Can I test the ports from my desk?', a: 'Yes, with Neo Probe on that PC: press **Connect a probe** first. The person there plugs the drive in; you see every step.' },
        { q: 'Port test: the test drive is full', a: 'Free at least 64 MB on it, or use another pendrive, then test the port again.' },
        { q: '"That is the same socket that passed as …"', a: 'You used the same port twice. Put the drive in the port named on the row.' },
        { q: '"Please select a ticket first before scanning ports."', a: 'Pick a build under **Connected build**.' },
        { q: 'Specs detection failed', a: 'Press **🔍 Auto-Detect Local Specs** again. If it keeps failing, run Neo Service as administrator.' }
      ],
      related: ['testrun.start', 'testrun.stress', 'qc.finish']
    },

    {
      id: 'testrun.stress',
      module: 'testrun',
      title: 'Running the stress test',
      summary: 'One button runs the whole set: a CPU speed score, an SSD speed test, then RAM, CPU and graphics torture with the temperatures logged. It takes about 45 minutes in the default mode.',
      who: 'Anyone who can open the testing console, on the build PC.',
      screen: 'client-screen',
      anchors: [{ sel: '#client-screen .stress-mode-head', place: 'append' }],
      region: ['#client-screen .stress-mode-card', '#client-screen .hud-console-container'],
      keywords: 'stress test throttle stability extreme prime95 cinebench furmark ram ssd console phase run duration minutes torture benchmark time remaining',
      before: [
        'Run it on the build PC. Close other programs. Do not use the PC while it runs.',
        'The PC must stay on for the whole time. Extreme runs for 1 to 2 days: use it only for high-value builds.',
        'Do not close or restart Neo Service while a test runs. If you try, it asks first. Closing stops the test before it finishes and closes Prime95, FurMark and the other test tools.'
      ],
      steps: [
        { t: 'Choose a mode with the three tabs: `🌡️ Throttle`, `🛡️ Stability` or `🔥 Extreme`.' },
        { t: 'Choose the **Duration** in the dropdown.' },
        { t: 'Press **▶ Run Stability Test** (the button name follows the mode). Answer **Is this the right PC?** if it appears.' },
        { t: 'Watch the console. The button says **⚡ Stress Testing...** and the dot pulses pink. You can go back to the board; the test keeps running.' },
        { t: 'The test runs in this order: **1.** Cinebench alone (about 10 minutes). **2.** SSD speed test alone (about 2 minutes per drive). **3.** RAM test, Prime95 and FurMark together.', tip: 'The CPU score and the SSD speed run alone on purpose, so nothing else slows them down.' },
        { t: 'When it ends the boxes fill in, and the Results area shows Prime95, the component passport and SSD health. The run is saved and synced by itself.' },
        { t: 'Look at the numbers and colours (see "Pass limits and colours"). Press **💾 Sync & Save** when you are happy.' }
      ],
      signs: [
        { look: { kind: 'btn', tone: 'ink', text: '🌡️ Throttle' }, name: 'Mode: Throttle', means: 'Thermal check. Cinebench, SSD, then RAM and FurMark for 10 or 15 minutes (default 15). No Prime95.', match: '#c-stress-mode-tabs .stress-mode-tab[data-mode="throttle"]' },
        { look: { kind: 'btn', tone: 'brand', text: '🛡️ Stability' }, name: 'Mode: Stability (default)', means: 'Ultimate torture. Prime95 (CPU and RAM) runs for the time you pick: 20, 30 (default) or 60 minutes. RAM and FurMark run up to 10 minutes of it.', match: '#c-stress-mode-tabs .stress-mode-tab[data-mode="stability"]' },
        { look: { kind: 'btn', tone: 'danger', text: '🔥 Extreme' }, name: 'Mode: Extreme', means: 'Endurance soak. Prime95 for 24 hours (default), 36 or 48 hours. The PC must stay powered and undisturbed.', match: '#c-stress-mode-tabs .stress-mode-tab[data-mode="extreme"]' },
        { look: { kind: 'chip', tone: 'muted', text: '3 runs' }, name: 'Run counter', means: 'How many finished runs this build has. A run that was cut off before anything finished does not count.', match: '#c-stress-run-badge' },
        { look: { kind: 'text', tone: 'brand', text: '⏳ Time Remaining: ~29m 40s' }, name: 'Status line while running', means: 'Shows `Testing...` for Cinebench, FurMark and RAM. While Cinebench and the SSD test run it reads "Cinebench and SSD first, then ~30m 0s". The countdown starts with the RAM, Prime95 and FurMark part and runs to the end of the longest of them (Prime95 in Stability and Extreme).', match: '#c-diagnostics-status' },
        { look: { kind: 'text', tone: 'success', text: 'Completed (14850 pts)' }, name: 'Status line: done', means: 'Green words are done. `Not measured (see console)` in red means no score was obtained. RAM shows `Passed` (green) or `Failed` (red).', match: '#c-diagnostics-status' },
        { look: { kind: 'dot', tone: 'muted' }, name: 'Grey dot', means: 'Nothing is running.', match: '#c-console-pulse.idle' },
        { look: { kind: 'dot', tone: 'brand' }, name: 'Pulsing pink dot', means: 'A test is running.', match: '#c-console-pulse.testing' },
        { look: { kind: 'text', tone: 'danger', text: '[RAM Error] …' }, name: 'Console line: red and bold', means: 'An error line, such as a RAM test that could not start.', match: '#c-console-box .console-line' },
        { look: { kind: 'text', tone: 'violet', text: '[RAM] …' }, name: 'Console line: indigo', means: 'A message from the RAM test.', match: '#c-console-box .console-line' },
        { look: { kind: 'text', tone: 'success', text: '… completed' }, name: 'Console line: green', means: 'A line with "completed", "success" or "Passed" in it: a step finished well.', match: '#c-console-box .console-line' },
        { look: { kind: 'text', tone: '#38bdf8', text: 'Launching …' }, name: 'Console line: light blue', means: 'A step is starting (Launching, Spawning, Starting, Initiating).', match: '#c-console-box .console-line' },
        { look: { kind: 'text', tone: 'ink', text: '[PHASE: CPU BENCHMARK]' }, name: 'Console tags [PHASE: …]', means: 'Which part the line is about: CPU BENCHMARK, GPU STRESS, RAM STRESSING, SSD SPEEDTEST, SENSOR POLLING.', match: '#c-console-box' },
        { look: { kind: 'text', tone: 'warning', text: '[WARN] … NOT MEASURED' }, name: 'Console line: [WARN]', means: 'Plain colour, but important: a tool gave no score, or a sensor could not be trusted. That number is left blank, never guessed.', match: '#c-console-box .console-line' }
      ],
      tips: [
        '**Cinebench** gives a CPU speed score. **Prime95** is heavy maths that finds a CPU or RAM that makes mistakes. **FurMark** burns the graphics card to test heat. The **SSD test** times reads and writes. The **RAM test** writes a pattern over about 85% of the RAM and reads it back.',
        'The temperatures come from the sensors for the whole run. If a sensor is missing the box stays empty and the console says why. Nothing is made up.',
        'If the PC has no graphics card, the console says the GPU readings come from the CPU\'s own graphics. The report then asks for a re-test.',
        'The SSD test needs about 2 GB free on each drive.'
      ],
      problems: [
        { q: 'It refuses to start: "Diagnostic binaries missing — refusing to run with placeholder data"', a: 'The test tools are missing on this PC. Ask the developer to install them. Nothing is faked.' },
        { q: '"Prime95 was asked for but prime95.exe was not found — Prime95 NOT RUN."', a: 'Prime95 did not run, and the report says so. In Settings, clear **Prime95 Executable** so the copy that comes with Neo Service is used, then run again. If it still happens, ask the developer to reinstall the test tools.' },
        { q: '"A test is already running on this PC. Neo Service reconnected to it."', a: 'Only one test at a time. The running one is shown. Wait for it to finish.' },
        { q: '"A stress test is running on this PC." when closing, restarting or updating', a: 'Press **Keep testing** and wait for the test to end. Choose the other button only if you mean to stop the test: it ends before it finishes.' },
        { q: 'The CPU temperature box is empty', a: 'The sensor driver is not working. Run Neo Service as administrator and ask the developer to repair the sensor driver, then run again.' },
        { q: 'Cinebench says no score (NOT MEASURED)', a: 'Close other programs and run **Neo Forge → CPU → Cinebench** on its own.' },
        { q: 'The window reloaded or the app closed during a run', a: 'See "If the app reloads or crashes during a test".' }
      ],
      related: ['testrun.limits', 'testrun.signoff', 'testrun.recover', 'bench.forge']
    },

    {
      id: 'testrun.limits',
      module: 'testrun',
      title: 'Pass limits and colours on the console',
      summary: 'What the temperature bars, the green and red borders, the SSD health card and the component passport mean, and the numbers behind them.',
      who: 'Anyone who can open the testing console. The limits are set in **Settings**; only people who can change settings can change them.',
      screen: 'client-screen',
      anchors: [{ sel: '#client-screen .bc-section-head .bc-section-title', place: 'append' }],
      region: ['#client-screen .telemetry-hud-grid', '#c-ssd-health-card', '#c-passport-grid', '#c-prime95-panel'],
      keywords: 'temperature thresholds limits pass fail colour green red amber bar 85 80 10000 5000 ssd minimum grade at spec slightly low below spec health life passport prime95',
      before: [
        'Standard limits (change in Settings): CPU 85 °C or less, GPU 80 °C or less, Cinebench R23 10,000 points or more (single-core 1,500), FurMark 5,000 points or more.'
      ],
      steps: [
        { t: 'Read the **CPU Package Temp** and **GPU Thermal Diode** bars while the test runs. Green is fine, amber is warm, red is hot.' },
        { t: 'After the run, look at the borders of the number boxes: green passed, red failed.' },
        { t: 'Check the SSD: the speed boxes, then the **SSD Health** card.' },
        { t: 'Read the Prime95 card and the passport cards in **Results**.' }
      ],
      signs: [
        { look: { kind: 'bar', tone: 'success', text: 'under 60 °C' }, name: 'Temperature bar: green', means: 'Cool: under 60 °C. The bar runs from 30 °C (empty) to 100 °C (full). During a run it follows the live temperature; afterwards it shows the run average.', match: '#c-hud-cpu-temp-bar, #c-hud-gpu-temp-bar' },
        { look: { kind: 'bar', tone: 'warning', text: '60 – 79 °C' }, name: 'Temperature bar: amber', means: 'Warm: 60 to 79 °C.', match: '#c-hud-cpu-temp-bar, #c-hud-gpu-temp-bar' },
        { look: { kind: 'bar', tone: 'danger', text: '80 °C and up' }, name: 'Temperature bar: red', means: 'Hot: 80 °C and above. This is a bar colour only. The pass limit is separate (CPU 85 °C, GPU 80 °C).', match: '#c-hud-cpu-temp-bar, #c-hud-gpu-temp-bar' },
        { look: { kind: 'bar', tone: 'brand', text: '80%' }, name: 'RAM and SSD bars', means: 'Progress of the RAM test (0 to 100%) and of the SSD test. The RAM tile text says how many MB are under load and any faults. `FAIL` or `ERROR` in the value means the RAM test failed or could not start.', match: '#c-hud-ram-bar, #c-hud-ssd-bar, #c-hud-ram-val' },
        { look: { kind: 'chip', tone: 'success', text: 'green border' }, name: 'Number box: green border', means: 'Passed its limit: max temperature at or under the limit, or a score at or over its minimum.', match: '#client-screen .diag-pass' },
        { look: { kind: 'chip', tone: 'danger', text: 'red border' }, name: 'Number box: red border', means: 'Failed its limit: too hot, or a score or speed below its minimum.', match: '#client-screen .diag-fail' },
        { look: { kind: 'chip', tone: 'success', text: '✓ Healthy' }, name: 'SSD Health: Healthy', means: 'Drive status is fine and life remaining is 30% or more.', match: '#c-ssd-health-badge.healthy, #c-ssd-health-bar' },
        { look: { kind: 'chip', tone: 'warning', text: '⚠ Warning' }, name: 'SSD Health: Warning', means: 'The drive reports a warning, or life remaining is under 30%. The bar is yellow.', match: '#c-ssd-health-badge.warning' },
        { look: { kind: 'chip', tone: 'danger', text: '✕ Critical' }, name: 'SSD Health: Critical', means: 'The drive is unhealthy or failed, or life remaining is under 10%. The bar is red.', match: '#c-ssd-health-badge.critical' },
        { look: { kind: 'chip', tone: 'success', text: 'Pass' }, name: 'Passport / Prime95 pill: green', means: 'CPU or GPU measured with no throttling. RAM with no Prime95 errors. Storage with a health status and 30% or more life. Prime95 `pass`.', match: '#c-passport-grid .dr-status-pass, #c-prime95-panel .dr-status-pass' },
        { look: { kind: 'chip', tone: 'warning', text: 'Warn' }, name: 'Passport / Prime95 pill: amber', means: 'CPU max 95 °C or more, or GPU max 90 °C or more (throttling). Storage life under 30%. Prime95 `aborted` (stopped early).', match: '#c-passport-grid .dr-status-warn, #c-prime95-panel .dr-status-warn' },
        { look: { kind: 'chip', tone: 'danger', text: 'Fail' }, name: 'Passport / Prime95 pill: red', means: 'RAM errors in Prime95, storage life under 10%, or Prime95 `fail` (calculation errors).', match: '#c-passport-grid .dr-status-fail, #c-prime95-panel .dr-status-fail' },
        { look: { kind: 'chip', tone: 'muted', text: 'Unverified' }, name: 'Passport pill: grey', means: 'Nothing measured yet for that part (for example, Prime95 was not run).', match: '#c-passport-grid .dr-status-unverified' }
      ],
      tips: [
        '**SSD minimum for the box colours and the report:** 75% of the drive\'s rated read speed and 70% of its rated write speed. If its rating is not known: SATA 400 / 350 MB/s, PCIe 3.0 1,500 / 1,000, PCIe 4.0 3,000 / 2,000, PCIe 5.0 6,000 / 5,000, hard disk 90 / 80. If the type is not known: the numbers in Settings (3,000 / 2,500).',
        '**SSD grade on the report (read / write MB/s it should reach):** SATA 480 / 380. PCIe 3.0 x2 1,500 / 900. PCIe 3.0 x4 2,800 / 2,200. PCIe 4.0 x2 3,200 / 2,500. PCIe 4.0 x4 6,000 / 4,500. PCIe 5.0 x2 6,000 / 4,500. PCIe 5.0 x4 11,500 / 9,000. A speed within 3% of the figure counts as met.',
        '`AT SPEC` means both met. `SLIGHTLY LOW` means one missed, by no more than 10%. `BELOW SPEC` means worse. `NOT GRADED` means the drive\'s PCIe speed could not be read.',
        'Cinebench and FurMark scores are hardware-dependent. A new build is held to the shop\'s standard numbers, so tell your lead if a part genuinely cannot reach them.'
      ],
      problems: [
        { q: 'An SSD box is red but the drive is a good SATA or Gen 3 drive', a: 'The box uses that drive\'s own minimum when it knows the drive. If it still looks wrong, check the storage name on the build is typed fully, then run **Neo Forge → SSD → Speed test**.' },
        { q: 'The bar is green but the CPU box is red', a: 'The bar turns red at 80 °C; the CPU limit is 85 °C. Colours and limits are different things. The box border is the pass or fail.' }
      ],
      related: ['testrun.stress', 'testrun.report', 'bench.forge']
    },

    {
      id: 'testrun.signoff',
      module: 'testrun',
      title: 'Signing off the stress testing',
      summary: 'When you have tortured the PC enough, press **😈 I have tortured this PC enough**. That is the only way the stress bar reaches 100%, and it is what finishes a build.',
      who: 'Anyone on the testing console for that build, after at least one finished run.',
      screen: 'client-screen',
      anchors: [{ sel: '#c-stress-progress-wrap .stress-head', place: 'append' }],
      region: ['#c-stress-progress-wrap', '#client-screen .bc-savebar'],
      keywords: 'sign off tortured enough finish complete stress progress bar sync save finished builds build timer save syncing',
      before: [
        'At least one finished stress run. A run that was cut off before anything finished does not count.',
        'To finish the build, every assembly and QC check must be ticked. Otherwise it stays in QC.'
      ],
      steps: [
        { t: 'Run as many tests as you want. Each finished run adds to the bar.' },
        { t: 'Press **💾 Sync & Save** to put the readings and checks on the build. Wait for the green line.' },
        { t: 'Press **😈 I have tortured this PC enough**.' },
        { t: 'If the build timer for this PC was started and never stopped, a dialog **Build timer still on** warns you that the build time is wrong. Press **Sign off anyway**, or cancel and ask the technician to stop the timer in the build form first.' },
        { t: 'Read the box **Stress testing done?**. It says how many runs and how long under load, and which checks are still open. Press **Yes, sign off**.' },
        { t: 'Wait for the message. If every check is ticked and the save synced, the build moves to Finished builds.' }
      ],
      signs: [
        { look: { kind: 'btn', tone: 'brand', text: '😈 I have tortured this PC enough' }, name: 'Sign-off button', means: 'Grey until there is at least one run.', match: '#c-btn-tortured-enough' },
        { look: { kind: 'btn', tone: 'success', text: '✓ Signed off' }, name: 'Signed off', means: 'Done. The button is switched off.', match: '#c-btn-tortured-enough' },
        { look: { kind: 'btn', tone: 'warning', text: '↻ Sign off again' }, name: 'Sign off again', means: 'The sign-off finished the build but could not reach the cloud, so the build is still active. Check the internet and press it.', match: '#c-btn-tortured-enough' },
        { look: { kind: 'bar', tone: 'warning', text: '45%' }, name: 'Stress progress bar', means: 'Grows with each finished run: 1 run 45%, 2 runs 68%, 3 runs 79%, 4 runs 84%, 5 runs 87%. It never goes past 90% by itself. Only the sign-off makes it 100% (green).', match: '#c-stress-bar, #c-stress-pct' },
        { look: { kind: 'text', tone: 'ink', text: '2 runs completed. Keep going or sign off.' }, name: 'Progress note', means: 'Says how many runs are done, or "Signed off after N runs."', match: '#c-stress-meta' },
        { look: { kind: 'btn', tone: 'muted', text: 'Test again…' }, name: 'Test again', means: 'After the sign-off (for example when the QC failed): ask to test the build again. Type why. The owner approves it in Super admin; then the sign-off is cleared and the build is back on the bench. Earlier runs stay in its log.', match: '#c-retest .qc-retest-btn, #m-retest .qc-retest-btn' },
        { look: { kind: 'text', tone: 'warning', text: 'Waiting for approval to test again' }, name: 'Waiting for approval', means: 'Your request to test again is with the owner. "Take the request back" cancels it.', match: '#c-retest .qc-retest-note.is-wait, #m-retest .qc-retest-note.is-wait' },
        { look: { kind: 'text', tone: 'brand', text: '⏳ Uploading diagnostic data to cloud…' }, name: 'Sync line: uploading', means: 'Wait. Do not close the app.', match: '#client-sync-status.syncing' },
        { look: { kind: 'text', tone: 'success', text: '✓ All data synced to cloud successfully.' }, name: 'Sync line: green', means: 'Saved. It is safe to close. The app returns to the board after a moment.', match: '#client-sync-status.success' },
        { look: { kind: 'text', tone: 'danger', text: '✕ Cloud sync failed — data saved locally.' }, name: 'Sync line: red', means: 'Saved on this PC only. Check the internet and press **🔄 Retry Sync**.', match: '#client-sync-status.error' },
        { look: { kind: 'btn', tone: 'brand', text: '💾 Sync & Save' }, name: 'Sync & Save', means: 'Sends everything on screen to the build. States: `⏳ Syncing to cloud...`, `✓ Synced`, `🔄 Retry Sync`.', match: '#btn-client-submit' }
      ],
      tips: [
        'Sync & Save puts the build in "QC testing" and ticks checks only from proof: USB, audio and video from the port tests. Cabinet, BIOS, drivers and Wi-Fi are ticked by a person in the build form.',
        'Sync & Save un-ticks "Windows activated" if the last Windows check was not Activated.',
        'You can sign off from the build form too. It asks the same two questions.'
      ],
      problems: [
        { q: '"Run at least one stress test before signing off."', a: 'No finished run is saved on this build yet. Run the test, or wait until a cut-off run has been kept.' },
        { q: '"Signed off, but it could not sync yet, so the build stays in active builds."', a: 'Check the internet and press the sign-off button again. The build moves once it has synced.' },
        { q: 'Signed off, but the build did not move to Finished builds', a: 'The box said some checks were still open. Tick them in the build form; it moves then.' },
        { q: 'The sign-off button is grey', a: 'No build is chosen, or there are no runs yet, or it is already signed off.' }
      ],
      related: ['qc.finish', 'qc.list', 'testrun.stress', 'testrun.report']
    },

    {
      id: 'testrun.report',
      module: 'testrun',
      title: 'The QC report: reading it and fixing a fail',
      summary: 'A printed or saved PDF certificate built from what the tests measured. Nothing on it is passed automatically: a test that was not run says "not run", and a reading that cannot be trusted says "re-test".',
      who: 'Anyone who can open the build form. Print it with **🖨️ Print QC Report** or **💾 Save as PDF** at the bottom of the build form (not on the bench).',
      keywords: 'qc report print pdf stamp approved failed re-test needed pending not measured pass fail certificate page result fix integrity',
      before: [
        'Run the stress test, **Sync & Save** and sign off first, so the report has everything.',
        'The PDF is named `QC_Report_<customer>_<last 6 of the code>.pdf`.'
      ],
      steps: [
        { t: 'Open the finished build and press **🖨️ Print QC Report**, or **💾 Save as PDF**.' },
        { t: '**Page 1**, the certificate: customer, Windows, parts and serials, the 13-item checklist, the four score tiles and the stamp.' },
        { t: '**Page 2**, lab data: the temperature table, the run chart, and the Cinebench, FurMark and SSD results against their minimum.' },
        { t: '**Next page**, hardware health: component passport, SSD identity and grade, case ports, serial inventory, drive speeds and ports.' },
        { t: '**Last page**, QC result: what failed and how to fix it, when each test ran and who ran it, and where every number comes from.' },
        { t: 'If the stamp is not `QC APPROVED`, read **QC Result** on the last page. Fix each item, run the named test again, then print again.' }
      ],
      signs: [
        { look: { kind: 'chip', tone: 'success', text: 'QC APPROVED' }, name: 'Stamp: QC APPROVED', means: 'Every measured test passed and nothing needs a re-test. "ALL QUALITY CHECKS PASSED — SYSTEM CLEARED FOR HANDOFF". Solid double border.', match: '#print-report-container .stamp-pass' },
        { look: { kind: 'chip', tone: 'danger', text: 'QC FAILED' }, name: 'Stamp: QC FAILED', means: 'A test failed. Grey box, heavy border. Do not hand over. Fix it and test again.', match: '#print-report-container .stamp-fail' },
        { look: { kind: 'chip', tone: 'warning', text: 'RE-TEST NEEDED' }, name: 'Stamp: RE-TEST NEEDED', means: 'Nothing failed, but a reading is missing or wrong. Dashed border. Measure it again.', match: '#print-report-container .stamp-pending' },
        { look: { kind: 'chip', tone: 'muted', text: 'PENDING' }, name: 'Stamp: PENDING', means: 'Nothing has been measured yet. Dashed border.', match: '#print-report-container .stamp-pending' },
        { look: { kind: 'chip', tone: 'success', text: '✓ PASS' }, name: 'PASS badge', means: 'That test met its limit.', match: '#print-report-container .print-pass-badge' },
        { look: { kind: 'chip', tone: 'danger', text: '✗ FAIL' }, name: 'FAIL badge', means: 'That test did not meet its limit.', match: '#print-report-container .print-fail-badge' },
        { look: { kind: 'chip', tone: 'muted', text: 'NOT MEASURED' }, name: 'NOT MEASURED chip', means: 'The test did not run, or the tool gave no value. Run it again.', match: '#print-report-container .print-nm-chip' },
        { look: { kind: 'chip', tone: 'warning', text: 'RE-TEST' }, name: 'RE-TEST chip', means: 'A reading could not be trusted, for example GPU temperature that came from the CPU\'s own graphics instead of the card.', match: '#print-report-container .print-nm-chip.is-wrong' },
        { look: { kind: 'chip', tone: 'danger', text: 'FAILED' }, name: 'QC Result row: FAILED', means: 'Needs fixing. The row says what was found and how to fix it.', match: '#print-report-container .lv-fail .pqr-lv' },
        { look: { kind: 'chip', tone: 'warning', text: 'RE-TEST' }, name: 'QC Result row: RE-TEST', means: 'Run this test again.', match: '#print-report-container .lv-retest .pqr-lv' },
        { look: { kind: 'chip', tone: 'muted', text: 'CHECK' }, name: 'QC Result row: CHECK', means: 'It passed, but look at this before handover. These do not block approval (RAM under its rated speed, Windows not activated, an unticked checklist item, the SSD slot).', match: '#print-report-container .lv-check .pqr-lv' },
        { look: { kind: 'icon', tone: 'ink', text: '✔  ✖' }, name: 'Checklist ✔ and ✖', means: '✔ ticked. ✖ not ticked (shown in red). A port that failed its test shows ✖ with its name.', match: '#print-report-container .print-chk-item' },
        { look: { kind: 'chip', tone: 'brand', text: '✓ AT SPEC' }, name: 'SSD verdict: AT SPEC', means: 'The drive reached its generation\'s speed.', match: '#print-report-container .print-ssd-verdict-badge.pass' },
        { look: { kind: 'chip', tone: 'warning', text: '~ SLIGHTLY LOW' }, name: 'SSD verdict: SLIGHTLY LOW', means: 'Missed by no more than 10%.', match: '#print-report-container .print-ssd-verdict-badge.mixed' },
        { look: { kind: 'chip', tone: 'muted', text: '✗ BELOW SPEC' }, name: 'SSD verdict: BELOW SPEC', means: 'Missed by more than 10%.', match: '#print-report-container .print-ssd-verdict-badge.below' },
        { look: { kind: 'text', tone: 'ink', text: 'NT-1A2B-3C4D' }, name: 'Integrity code', means: 'Made from the test numbers. If a number is changed the code changes.', match: '#print-integrity-code' },
        { look: { kind: 'text', tone: 'warning', text: 'rear port?' }, name: 'rear port note', means: 'Windows listed the port you tested on the back panel. Test it again with the drive in the front port.', match: '#print-report-container .ptm-warn' },
        { look: { kind: 'text', tone: 'ink', text: '—' }, name: 'Score tiles', means: 'QC tile: ticked checklist items out of 13. Stress tile: PASS or FAIL (Prime95), RUN, or not run. Thermal tile: degrees below the QC limit (+) or above (-). Result tile: APPROVED, FAILED, RE-TEST or PENDING.', match: '#print-report-container .print-score-tile' }
      ],
      tips: [
        'Pass limits on the report: CPU and GPU max temperature, Cinebench, FurMark, SSD read and write, RAM test, Prime95, and every case port you tested. See "Pass limits and colours".',
        '**What to do on a fail:** CPU or GPU too hot: check the cooler seating, paste, fans or pump, airflow, then re-run. Cinebench or FurMark too low: check power limits, background programs, that the monitor is on the graphics card, and the driver; re-run in **Neo Forge**. SSD slow: use the CPU-connected M.2 slot with its heatsink, update the firmware, then **Neo Forge → SSD → Speed test**. RAM errors or Prime95 errors: reseat the RAM, turn EXPO or XMP off, load BIOS defaults, test each stick alone. Port failed: check the front-panel cable on the motherboard, or free space on the test drive, then test it again. No CPU temperature: run as administrator and run the stress test again.',
        '`CHECK` items are a heads-up, not a fail. Tick the missing checklist items in the build form and print again.',
        'Windows keys print masked, with only the last 5 characters shown. The full key stays on the build.'
      ],
      problems: [
        { q: 'The report says RE-TEST for GPU temperature', a: 'The readings came from the CPU\'s built-in graphics. Make sure the monitor is on the graphics card and its driver is installed, then run **Neo Forge → GPU → FurMark**.' },
        { q: '"Report generation failed" or "Report renderer failed to load"', a: 'Tell the developer. A blank report is never printed.' },
        { q: 'The stamp says QC FAILED but I fixed the part', a: 'The report shows the last saved test. Run the test again, press **Sync & Save**, then print again.' }
      ],
      related: ['testrun.limits', 'testrun.signoff', 'bench.forge', 'qc.finish', 'qc.list']
    },

    {
      id: 'testrun.recover',
      module: 'testrun',
      title: 'If the app reloads or crashes during a test',
      summary: 'A running test lives in the app\'s background and is written to disk as it goes. If the window reloads, the test carries on. If the app stops, what had already finished is kept.',
      who: 'Everyone. It happens by itself.',
      keywords: 'crash reload resume reconnect interrupted cut off power loss window stopped recovered test still running log',
      steps: [
        { t: 'Open Neo Service again and sign in. It takes you back to the screen you were on, including the same build\'s console.' },
        { t: 'Read the yellow message at the top. It says what happened.' },
        { t: 'Open the build\'s console. A test that is still running shows **⚡ Stress Testing… (reconnected)** and its log comes back.' },
        { t: 'A test that finished while the window was away is saved on the build for you. Wait for the green message.' },
        { t: 'A test that was cut off keeps the parts that had finished. Run the missing parts again. The console and the report show which are `NOT MEASURED`.' },
        { t: 'Press **💾 Sync & Save** if the sync line is red.' }
      ],
      signs: [
        { look: { kind: 'text', tone: 'warning', text: '⚡ Stress Testing… (reconnected)' }, name: 'Reconnected test', means: 'The test kept running while the window reloaded. The log is replayed and "Reconnected to the test that started at …" is added.', match: '#btn-run-auto-diagnostics' },
        { look: { kind: 'text', tone: 'warning', text: 'Reconnected · running since 3:10 pm' }, name: 'Status line: reconnected', means: 'Shows the time it started and the part it is on now.', match: '#c-diagnostics-status' },
        { look: { kind: 'chip', tone: 'muted', text: 'Cut off — kept what finished' }, name: 'Cut off (on the report)', means: 'The app stopped during that run. The parts that had finished were kept; the rest are NOT MEASURED. The build\'s event log also says what was kept.', match: '#print-report-container #print-record-section' },
        { look: { kind: 'text', tone: 'warning', text: 'Neo Service\'s window stopped … and was reloaded' }, name: 'Yellow message after a crash', means: 'The window stopped and was reloaded. Anything finished was kept. The details are saved in a crash record for the developer; they go to the server by themselves.' }
      ],
      tips: [
        'Only one test runs at a time on a PC. Starting a second one reconnects you to the first.',
        'A cut-off run that kept nothing is not counted as a stress run, so sign-off stays locked until a real run is saved.',
        'If you are on another build\'s console when a test finishes, open the build it belongs to. It is saved when you do.'
      ],
      problems: [
        { q: '"A stress test for … is still running on this PC. Open that build on the bench to watch it."', a: 'Open that build\'s console. You cannot start another test until it ends.' },
        { q: '"The stress test that was running did not finish: …"', a: 'Read the reason and run it again.' },
        { q: 'The PC lost power in the middle of a long test', a: 'Start the app again. Whatever finished is kept. Run the rest again, then **Sync & Save**.' }
      ],
      related: ['testrun.stress', 'bench.forge', 'testrun.signoff']
    },

    {
      id: 'testrun.serviceqc',
      module: 'testrun',
      title: 'The Service QC bench (after a repair)',
      summary: 'A different bench, for a repaired customer PC. It runs on that PC and walks you through a health check, a stability test, the customer\'s goals, and a result line the customer reads.',
      who: 'Whoever works the QC "After service" tab.',
      keywords: 'service qc after service bench test health check stability game fps work goal finish customer pc repaired',
      steps: [
        { t: 'Go to **QC** and open the **After service** tab. On a job press **Start the bench test** (or **Open the bench test** if it is already started). Do it on the customer\'s repaired PC.' },
        { t: '**1. Health check:** press **Run the health check**. It reads every drive (nothing is written), the idle temperatures, and the hardware errors Windows logged in the last 7 days. About 30 seconds.' },
        { t: '**2. Stability test:** press **Start the N-minute stability test**. Prime95 and FurMark run together for 15, 30 or 60 minutes, as the service desk chose. Leave the PC alone. It stops by itself.' },
        { t: '**3. Goals:** one step for each goal the desk set. For a game: pick it in the list (or type its .exe) and capture it; the average FPS must reach the target. For a piece of work: time it and press **It finished** or **It failed or crashed**.' },
        { t: '**4. Finish:** read the customer line (you can change it), then press **Save the QC result**.' },
        { t: 'Press **Print the QC report** or **Save as PDF**, then **Done**.' }
      ],
      signs: [
        { look: { kind: 'chip', tone: 'success', text: 'OK' }, name: 'Chip: OK', means: 'This line is fine.', match: '.qcb-chip.qcb-ok' },
        { look: { kind: 'chip', tone: 'warning', text: 'Check' }, name: 'Chip: Check', means: 'Look closer. Idle temperature 60 °C or more, hardware errors in the last 7 days, a CPU or GPU reaching 95 °C or more, or a temperature that could not be measured.', match: '.qcb-chip.qcb-warn' },
        { look: { kind: 'chip', tone: 'danger', text: 'Problem' }, name: 'Chip: Problem', means: 'A drive in a bad state, Prime95 errors or stopped early, hardware errors during the test, CPU at 100 °C or more, or GPU at 105 °C or more.', match: '.qcb-chip.qcb-bad' },
        { look: { kind: 'icon', tone: 'success', text: '✓' }, name: 'Step number: tick', means: 'The step is done and good. A ✕ means done with a problem.', match: '.qcb-n' }
      ],
      tips: [
        'Nothing is written to the customer\'s drives. There is no Cinebench or SSD speed test here.',
        'The Finish step stays off until every step is done: "Not done yet: …".',
        'The ticket and the customer\'s tracking page show the result once you save it.'
      ],
      problems: [
        { q: '"This QC test has finished. Its result is on the ticket."', a: 'It is already saved. Open the ticket to see it, or press **Print the QC report**.' },
        { q: '"Pick the game from the list, or type its .exe name."', a: 'Open the game first, then press **Refresh** in the step and pick it.' }
      ],
      related: ['service.qc', 'qc.list', 'qc.finish']
    }
  ]);
})();
