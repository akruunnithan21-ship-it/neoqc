/* Help guides: your account menu, History, Settings, notifications and updates (account-menu.js, history-page.js, settings-plus.js, app.js), and the developer's panels (superadmin.js, activity-view.js). */
(function () {
  'use strict';
  if (!window.NeoHelp) return;

  window.NeoHelp.addMany([
    {
      id: 'acct.menu',
      module: 'account',
      title: 'Your account menu',
      summary: 'Click your name at the top right. You get your work for today, the look of this PC, your profile, your PIN, and **Sign out**.',
      who: 'Everyone who is signed in.',
      anchors: [{ sel: '#account-menu .am-head', place: 'append', small: true }],
      region: ['#account-menu', '#titlebar-user'],
      keywords: 'account menu pill name avatar my work today pin change theme size sign out logout my profile photo picture mobile phone number',
      steps: [
        { t: 'Click your name (top right, in the title bar). The menu opens under it. `Esc` closes it.' },
        { t: '**My work today** opens a list. **With you now** is what is assigned to you. **Done today** is what you finished, with the time. Click an item to open it.' },
        { t: 'Under **Theme on this PC**, pick `Light`, `Dark`, `Sand`, `Midnight` or `Match Windows`. It changes at once and stays on this PC.' },
        { t: 'Under **Size**, pick `90%`, `100%`, `110%` or `125%` if the text is too small or too large.' },
        { t: '**Change my PIN:** type your current PIN, then the new one twice. The new PIN is 6 digits (8 for leads at rank 4 and above). Press **Change PIN**.', tip: 'Avoid 111111 or 123456. The app refuses easy ones.' },
        { t: '**My profile:** press **Choose a photo** to pick a picture from this PC, or **Remove photo**. Type or change your **Mobile number**. Press **Save**.', tip: 'The picture is cut to a square for you. Your name, designation, department and email are shown there too; the IT department changes those.' },
        { t: '**Check for updates** looks for a newer Neo Service. **What\'s new** shows the notes for this version.' },
        { t: '**Sign out** asks you to confirm. Anything open and not saved is lost, so save first.' }
      ],
      signs: [
        { look: { kind: 'icon', tone: 'brand', text: 'A' }, name: 'Round avatar with your first name', means: 'Your account. Click to open this menu. It shows your photo, or your initials.', match: '#titlebar-user, #tbu-avatar, #account-menu .am-av' },
        { look: { kind: 'chip', tone: 'brand', text: 'Dark' }, name: 'Highlighted theme or size', means: 'The one you are using now.', match: '#account-menu .am-theme.on, #account-menu .am-size.on' },
        { look: { kind: 'text', tone: 'danger', text: 'Sign out' }, name: 'Sign out turns red when you point at it', means: 'It ends your session on this PC only. Your phone and the website stay signed in.', match: '#account-menu [data-am="out"]' }
      ],
      tips: [
        'The same PIN signs you in to Neo Service, the NeoHR app and the staff website. Nobody else can see it.',
        'A rank 5 account also has an **Activity log** row here.'
      ],
      problems: [
        { q: '"The current PIN is not right."', a: 'Retype it slowly. If you have forgotten it, ask the IT department to reset it.' },
        { q: '"Check the mobile number" in My profile', a: 'Type 10 digits, or the full number with its country code, such as +971 for the Gulf.' },
        { q: '"That picture could not be read" or "is too small"', a: 'Choose a JPG, PNG or WebP photo at least 96 pixels across. A photo from a phone works.' },
        { q: 'My name or designation is wrong', a: 'Ask the IT department. You cannot change those yourself, because they decide what you see in the app.' },
        { q: '"That PIN is too easy to guess."', a: 'Do not use one repeated digit or a straight run such as 123456. Choose another.' },
        { q: '"Not connected. Try again when you are online."', a: 'Check the internet, then try again.' },
        { q: '"Could not load" under My work today', a: 'Open it again in a moment. Check the connection.' }
      ],
      related: ['acct.settings', 'acct.notify', 'start.signin']
    },

    {
      id: 'acct.history',
      module: 'account',
      title: 'History: finished work',
      summary: 'One page of everything that is **finished**: new PCs, repairs and warranty parts, newest first. Search it, narrow it by time and result, and open any row.',
      who: 'Anyone who can open a screen with work in it. You see builds if you can open QC or Customers, repairs with a Service role, warranty parts with an RMA role. It is read-only.',
      anchors: [
        { sel: '#hp .hp-head-m h2', place: 'append', small: true }
      ],
      region: ['#hp', '.hist-btn[data-history]'],
      keywords: 'history finished closed past old search deleted restore customer name phone serial handed over',
      before: [
        'The **History** button sits at the top right of Overview, Customers, and the QC, Service and RMA screens. It opens on that screen\'s kind of work.'
      ],
      steps: [
        { t: 'Press **History**.' },
        { t: 'Type in the search box: a name, phone, ticket code, device or serial. Every word must match.' },
        { t: 'Pick the kind: `Everything`, `New PCs`, `Repairs` or `Warranty`. You only see the kinds you may open.' },
        { t: 'Pick the time: `All time`, `7 days`, `30 days` or `This year`.' },
        { t: 'Pick the result if you need to: `Any result`, `Finished well`, `Not fixed`, `Cancelled`.' },
        { t: 'Click a row. The finished ticket opens on top. Close it to come back to the list.' },
        { t: 'Press **Show more** at the bottom for the next 50. `Esc` or × closes History.' }
      ],
      signs: [
        { look: { kind: 'chip', tone: 'ink', text: 'Repairs' }, name: 'White raised chip', means: 'The filter you picked: kind or time.', match: '#hp .hp-chip.on' },
        { look: { kind: 'text', tone: 'success', text: 'Handed over 3 Dec' }, name: 'Green result', means: 'Finished well, or handed over to the customer.', match: '#hp .hp-res.tone-ok' },
        { look: { kind: 'text', tone: 'danger', text: 'Unrepairable' }, name: 'Red result', means: 'Not fixed: could not repair, declined, rejected, out of warranty, or lost and compensated.', match: '#hp .hp-res.tone-bad' },
        { look: { kind: 'text', tone: 'warning', text: 'Finished, not handed over yet' }, name: 'Amber result', means: 'A build was finished in the last two weeks and nobody has marked it handed over.', match: '#hp .hp-res.tone-wait' },
        { look: { kind: 'text', tone: 'muted', text: 'Cancelled' }, name: 'Grey result', means: 'Cancelled or withdrawn, or an old build never marked handed over.', match: '#hp .hp-res.tone-off' },
        { look: { kind: 'icon', tone: 'muted', glyph: '▭' }, name: 'Card icon: New PC', means: 'A finished build.', match: '#hp .hp-row[data-hp-kind="build"] .hp-ic' },
        { look: { kind: 'icon', tone: 'muted', glyph: '🔧' }, name: 'Wrench icon: Repair', means: 'A finished Service ticket: repair, visit or remote help.', match: '#hp .hp-row[data-hp-kind="service"] .hp-ic' },
        { look: { kind: 'icon', tone: 'muted', glyph: '🛡' }, name: 'Shield with a tick: Warranty', means: 'A finished RMA part.', match: '#hp .hp-row[data-hp-kind="rma"] .hp-ic' },
        { look: { kind: 'btn', tone: 'ink', text: '⟲ History' }, name: 'History button (clock with an arrow)', means: 'Opens this page.', match: '.hist-btn[data-history]' }
      ],
      tips: [
        'Opened from **RMA**, History hides claims whose warranty has ended and tells you how many ("N more hidden"). Open it from another screen to see them.',
        'Under each row: how long the job took, and who did it.',
        'A **Deleted** button shows for the developer only, to see deleted tickets.'
      ],
      problems: [
        { q: '"There is no finished work you can open."', a: 'Your roles do not include any screen with work. Ask a lead.' },
        { q: '"Could not load the history"', a: 'Press **Try again**. If it keeps failing, check the internet.' },
        { q: '"Nothing here"', a: 'Remove a filter. The search must match every word.' }
      ],
      related: ['acct.menu', 'overview.screen', 'care.find']
    },

    {
      id: 'acct.settings',
      module: 'account',
      title: 'Settings',
      summary: 'The options for this PC, plus people and QC limits for leads. **Some changes happen the moment you click. Others wait until you press Save Settings.**',
      who: 'Anyone can open Settings. Managing people needs rank 4 or 5. Changing a rank is the developer only. The cloud database section is locked and for the developer only.',
      anchors: [{ sel: '#settings-modal .settings-header-title', place: 'append', small: true }],
      region: ['#settings-modal'],
      keywords: 'settings options theme sand midnight dark light accent colour aurora glass blur size motion start screen people access roles pools presets demo data qc limits temperature thresholds backup restore wipe reseed update about',
      before: [
        'Open **Settings** (gear at the bottom of the left strip).',
        'The note at the bottom tells you which changes are instant: **Appearance, Start screen, QC FPS and People apply at once. The other fields save with Save Settings.**'
      ],
      steps: [
        { t: '**Appearance.** Pick a theme: `Neo Glass Light`, `Neo Glass Dark`, `Sand` (warm light), `Midnight` (deep black) or `Match Windows`. Pick an accent colour: Neo pink, Red, Purple, Blue, Cyan, Green or Gold. Set the aurora (`Off`, `Subtle`, `Normal`, `Vivid`), `Backdrop dots`, `Glass blur` (`Soft`, `Normal`, `Strong`), `Interface size` and `Reduce motion`. All apply at once.' },
        { t: '**General.** Choose your **Start screen**: `Automatic`, `Overview`, `Service`, `RMA` or `QC`. A screen you cannot open is skipped. Further down: the component catalogue, shop name and contact, how the builds list is sorted, and three switches: `Notification Sounds`, `Disable Strict QC Lock`, `Auto-Detect System Specs`.', tip: 'Leave **Disable Strict QC Lock** off unless a lead tells you otherwise. It lets a ticket be completed without finishing every check.' },
        { t: '**People & access.** The practice-data switch is here: `Show demo service and RMA data` fills Service and RMA with practice tickets. Real tickets come back when you turn it off. Rank 4 and above also see the People list and the designation presets.' },
        { t: '**QC & Testing.** The game FPS settings (`Recording length`, `Time to switch to the game`) apply at once. Temperature limits, benchmark pass marks, the default stress-test length and `Auto-Generate PDF on Completion` save with **Save Settings**.' },
        { t: '**Tracker portal.** The customer tracking site, and how soon before a deadline a build is flagged as urgent.' },
        { t: '**Updates & about.** **Check for updates**, **What\'s new**, which version this is, **Open the log folder** and **Restart Neo Service**. Restarting closes what is open. **Neo Probe** makes the USB stick for testing a customer\'s PC from your desk.' },
        { t: '**System.** Tool paths for the test programs, and Data Management (see the warning below). The database box is locked.' },
        { t: 'Press **Save Settings** for anything that is not instant. × closes without saving the fields you typed.' }
      ],
      signs: [
        { look: { kind: 'ring', tone: 'brand', text: 'Neo Glass Dark' }, name: 'Theme card with a pink ring', means: 'The theme you use now.', match: '#settings-modal .nt-theme-card.active' },
        { look: { kind: 'dot', tone: 'brand' }, name: 'Accent swatch', means: 'Round colour picker for the app\'s main colour.', match: '#settings-modal .appearance-swatch' },
        { look: { kind: 'chip', tone: 'brand', text: 'Normal' }, name: 'Highlighted option in a pill row', means: 'The current choice (aurora, glass, size, start screen, recording length).', match: '#settings-modal .nt-seg button.active' },
        { look: { kind: 'chip', tone: 'danger', text: 'Locked' }, name: 'Red badge: Locked', means: 'The cloud database setting is locked. Leave it alone.', match: '#admin-lock-badge' },
        { look: { kind: 'chip', tone: 'warning', text: 'New — not staff yet' }, name: 'Amber row: New — not staff yet', means: 'Someone has made a login but has not been set up. A lead opens them, sets the designation and turns on Staff.', match: '#settings-ops-people-list .q-prow.is-new, #settings-ops-people-list .q-role.is-new' },
        { look: { kind: 'chip', tone: 'muted', text: 'Inactive' }, name: 'Faded row: Inactive', means: 'This person has left or been switched off. They cannot sign in.', match: '#settings-ops-people-list .q-prow.is-inactive, #settings-ops-people-list .q-role.is-off' },
        { look: { kind: 'chip', tone: 'muted', text: 'Lead (auto)' }, name: 'Lead (auto)', means: 'Rank 3 and above are leads in every part automatically.', match: '#settings-ops-people-list .q-role.is-auto' },
        { look: { kind: 'chip', tone: 'brand', text: 'Service pool' }, name: 'Pool tag', means: 'Usually takes builds or service jobs.', match: '#settings-ops-people-list .q-role.is-pool' },
        { look: { kind: 'btn', tone: 'danger', text: 'Wipe & Reset' }, name: 'Reseed, Restore, Wipe & Reset', means: 'Dangerous. They overwrite tickets on this PC. Read the warning in this guide first.', match: '#btn-reseed-data, #btn-settings-restore, #btn-settings-wipe' }
      ],
      tips: [
        'Themes and size are also in your account menu, so you rarely need Settings for them.',
        '**Match Windows** follows the Windows light or dark setting and changes live. **Reduce motion** also respects Windows\' own animation setting.',
        'A change to someone\'s roles reaches them at their next sign-in or restart.'
      ],
      problems: [
        { q: 'I can\'t change someone in People', a: 'Only rank 4 and above manage people. Only the developer changes a rank 4 or 5 account. You cannot change your own roles, rank or Active/Staff switches. Ask someone senior.' },
        { q: '"Demo data is on. Turn it off above to change this."', a: 'Switch off the demo data in **People & access**, then try again.' },
        { q: '"Settings were not saved."', a: 'Read the reason shown with it. Fix it and press **Save Settings** again.' }
      ],
      related: ['acct.menu', 'start.roles', 'start.colours']
    },

    {
      id: 'acct.settings.probe',
      module: 'account',
      title: 'Make or update a Neo Probe stick',
      summary: 'A probe stick is a USB stick with Neo Probe on it. Open it on a customer\'s PC, and you can test that PC from your desk.',
      who: 'Everyone can make one. The Builds team uses it.',
      region: ['#ps-root'],
      keywords: 'neo probe stick usb pendrive make update copy download old version start neo probe settings',
      before: [
        'A USB stick with about 380 MB free. It gets the name NEO PROBE. Your own files on it are kept.',
        'Internet on this PC.'
      ],
      steps: [
        { t: 'Open **Settings** → **Updates & about** and go to **Neo Probe**.' },
        { t: 'Plug in the stick. It appears in the list by itself.' },
        { t: 'Press **Make probe stick** and leave the stick in. The app downloads Neo Probe, copies it and checks the copy. The next stick skips the download.' },
        { t: 'When it says **Ready**, take the stick out.' },
        { t: 'At the customer\'s PC: open the stick, double-click **Start Neo Probe** and press **Yes**.' }
      ],
      signs: [
        { look: { kind: 'btn', tone: 'brand', text: 'Update stick' }, name: 'Update stick', means: 'The stick has an older Neo Probe. Older ones cannot run every test. Press it to put the newest one on.', match: '#ps-root .ps-row [data-ps="make"].primary-pink-btn' },
        { look: { kind: 'chip', tone: 'success', text: 'Up to date' }, name: 'Up to date, or Ready', means: 'The stick has the newest Neo Probe. You can take it out and use it.', match: '#ps-root .ps-line.ok' },
        { look: { kind: 'chip', tone: 'warning', text: 'The newest is …' }, name: 'Amber line', means: 'The stick works, but a newer Neo Probe is out.', match: '#ps-root .ps-line.warn' },
        { look: { kind: 'chip', tone: 'danger', text: 'The copy does not match' }, name: 'Red line', means: 'The stick was not made. The line says why.', match: '#ps-root .ps-line.bad' }
      ],
      tips: [
        'Plug an old probe stick into your PC while the app is open, and a notice offers to update it.',
        'Windows does not start programs from a USB stick by itself, so someone always has to double-click it.'
      ],
      problems: [
        { q: 'My stick is not in the list', a: 'Try another USB port or another stick. External hard drives, and a few sticks that Windows treats as one, are not listed. For those, press **Download the file instead** and copy the file that starts with Neo-Probe yourself.' },
        { q: '"Not enough room on the stick"', a: 'Delete something from the stick, or use another one. The app never deletes your files.' },
        { q: '"The copy on the stick does not match"', a: 'The stick may be failing. Use another one.' },
        { q: '"Windows would not let the app write to the stick"', a: 'Close Neo Probe if it is open from this stick. If the stick has a lock switch, turn it off.' }
      ],
      related: ['bench.probe', 'acct.settings']
    },

    {
      id: 'acct.settings.danger',
      module: 'account',
      title: 'Settings → System: backup, restore, reseed, wipe',
      summary: '**Backup (JSON)** is safe. **Reseed Demo Data**, **Restore (JSON)** and **Wipe & Reset** overwrite what is on this PC. Do not use them on a PC that holds real tickets unless a lead tells you to.',
      who: 'Anyone who opens Settings can see these buttons, so be careful.',
      anchors: [{ sel: '#settings-modal #tab-advanced .settings-action-buttons', place: 'before', small: true }],
      region: ['#settings-modal #tab-advanced .settings-action-buttons'],
      keywords: 'backup restore reseed wipe reset factory delete erase danger overwrite',
      before: [
        'Make a **Backup (JSON)** first. It saves every ticket and setting on this PC to a file.',
        'Each dangerous button asks you to confirm. Read the message before you press the red one.'
      ],
      steps: [
        { t: '**Backup (JSON):** press it and keep the file somewhere safe. Nothing changes on the PC.' },
        { t: '**Restore (JSON):** pick a backup file. The app asks "Are you sure you want to restore this backup?" It **replaces** everything on this PC with the file.' },
        { t: '**Reseed Demo Data:** replaces your tickets with practice ones. The warning says "This will overwrite your current tickets with mock demo data." Practice builds stay on this PC: saving one never sends it to the cloud.' },
        { t: '**Wipe & Reset:** deletes every ticket and setting on this PC. The box is titled **Factory reset** and says it cannot be undone. Only press **Delete everything** if a lead has asked you to.' }
      ],
      tips: [
        'Tickets that were already saved to the cloud come back at the next sync. Tickets that were never saved to the cloud do not.',
        'A save that could not reach the cloud is sent again by itself, about every 15 seconds, once the connection is back. Keep Neo Service open until it has gone.',
        'If you did this by mistake, do not create new tickets. Tell a lead.'
      ],
      related: ['acct.settings']
    },

    {
      id: 'acct.notify',
      module: 'account',
      title: 'The bell, "What\'s new" and the update pill',
      summary: 'The **bell** on the QC screen lists flags people have raised on builds. **What\'s new** shows the notes after an update. The **update pill** at the very top says when a new version is ready.',
      who: 'Everyone sees What\'s new and the update pill. The bell is on the QC screen.',
      anchors: [
        { sel: '#notif-panel .notif-head > span', place: 'append', small: true },
        { sel: '#changelog-modal .modal-header h2', place: 'append', small: true }
      ],
      region: ['#notif-panel', '#btn-notif-bell', '#update-status-pill', '#changelog-modal'],
      keywords: 'bell notification flag critical warn info resolve open ticket update pill version whats new changelog restart download',
      steps: [
        { t: '**The bell.** Click the bell on the QC screen. Each card is a flag: the part of the build it is about, the customer, what is wrong, and the time.' },
        { t: 'Press **Open ticket** to go to the build, or **Mark resolved** when it is dealt with.' },
        { t: 'Press **Refresh** in the bell panel for the latest. It also refreshes every minute.' },
        { t: '**An update.** When the pill at the top says `Update vX found`, click it. It downloads. Then it says `Update vX ready — restart to install`.' },
        { t: 'Save what you are doing, then click the green pill (or answer **Restart Now** in the box that appears). Pick **Later** if you are busy.' },
        { t: '**What\'s new.** After a restart, a window called **NEO SERVICE UPDATED** lists what changed. Press the **Launch Neo Service** button to close it. It does not show again for this version. Open it any time from your account menu or from **Settings** → **Updates & about**.' }
      ],
      signs: [
        { look: { kind: 'dot', tone: 'danger', text: '3' }, name: 'Red number on the bell', means: 'How many flags are open (9+ if more than nine).', match: '#notif-badge' },
        { look: { kind: 'icon', tone: 'danger', glyph: '🔔' }, name: 'Bell that pulses', means: 'At least one open flag is critical.', match: '#btn-notif-bell.has-critical' },
        { look: { kind: 'bar', tone: 'info' }, name: 'Blue-edged flag', means: 'For information.', match: '#notif-list .notif-item.sev-info' },
        { look: { kind: 'bar', tone: 'warning' }, name: 'Amber-edged flag', means: 'A warning. Someone should look.', match: '#notif-list .notif-item.sev-warn' },
        { look: { kind: 'bar', tone: 'danger' }, name: 'Red-edged flag with a pink-red tint', means: 'Critical. Deal with it first.', match: '#notif-list .notif-item.sev-critical' },
        { look: { kind: 'chip', tone: 'muted', text: 'Checking for updates…' }, name: 'Update pill (grey)', means: 'Checking. Nothing to do.', match: '#update-status-pill' },
        { look: { kind: 'chip', tone: 'brand', text: 'Update vX found' }, name: 'Update pill (pink)', means: 'A new version exists. Click to download. It then shows `Downloading update… N%`.', match: '#update-status-pill.is-available, #update-status-pill.is-downloading' },
        { look: { kind: 'chip', tone: 'success', text: 'Update vX ready' }, name: 'Update pill (green)', means: 'Downloaded. Click to restart and install.', match: '#update-status-pill.is-ready' },
        { look: { kind: 'chip', tone: 'danger', text: 'Update check failed' }, name: 'Update pill (red)', means: 'The check failed. Try **Check for updates** again in a minute.', match: '#update-status-pill.is-error' }
      ],
      tips: [
        'The app never installs an update by itself. You choose when.',
        'Nothing needs attention? The bell says "Nothing needs attention right now."'
      ],
      problems: [
        { q: '"Could not resolve the flag"', a: 'Check the internet and press **Mark resolved** again.' },
        { q: 'The pill is red every time', a: 'Open **Settings** → **Updates & about** and press **Check for updates** to see the reason. Tell the developer if it keeps happening.' }
      ],
      related: ['start.colours', 'acct.menu']
    },

    {
      id: 'admin.superadmin',
      module: 'admin',
      title: 'Super admin',
      summary: 'One panel with the developer\'s tools: look-into tools, fix tools and system settings. It adds no powers of its own. Each tile opens a tool that already exists.',
      who: 'Developer (rank 5) only. It asks you to confirm with your password before it opens. Everyone else does not see it on the left strip.',
      anchors: [{ sel: '.sa-sheet .own-title', place: 'append', small: true }],
      region: ['.sa-sheet'],
      keywords: 'super admin developer rank 5 owner tools deleted tickets crash reports pcs history this pc',
      steps: [
        { t: 'Click **Super admin** (shield with a star) on the left strip. Confirm when it asks.' },
        { t: '**Look into:** Activity log, PCs, Crash reports, History.' },
        { t: '**Fix:** Owner tools for one build (type the six-letter code of the build and press **Open**), and Deleted tickets (Service and RMA tickets that were deleted, with the reason, and a way to restore one).' },
        { t: '**Set up:** jumps to the matching **Settings** tab: People & access, QC & Testing, Tracker portal, Updates & about, Advanced.' },
        { t: '**This PC:** the version, the PC\'s name, whether the cloud is connected, whether demo data is on, how many builds are on this PC, and how many log events are waiting to send.' }
      ],
      signs: [
        { look: { kind: 'icon', tone: 'brand', glyph: '★' }, name: 'Super admin on the left strip', means: 'Shield with a star. Opens this panel.', match: '#app-rail .rail-item[data-section="superadmin"]' },
        { look: { kind: 'text', tone: 'success', text: 'Connected' }, name: 'Green fact', means: 'That setting is fine, for example the cloud is connected.', match: '.sa-facts .is-ok dd' },
        { look: { kind: 'text', tone: 'warning', text: 'On (practice tickets)' }, name: 'Amber fact', means: 'Take a look: not connected, or practice data is on.', match: '.sa-facts .is-warn dd' }
      ],
      tips: [
        'The password you give is checked with the server and is not kept. The panel stays unlocked for 15 minutes, or until you sign out.',
        'A fix on a build is written into that build\'s own history, with who did it and what changed.'
      ],
      problems: [
        { q: '"Super admin is for rank 5."', a: 'Only the developer can open it.' },
        { q: '"No build with the code … on this PC."', a: 'Type the six letters after the # on the build. The build must be on this PC. Sync, then try again.' }
      ],
      related: ['admin.activity', 'acct.settings', 'acct.history']
    },

    {
      id: 'admin.activity',
      module: 'admin',
      title: 'Activity log',
      summary: 'Who did what, and on which PC: sign-ins, builds opened and saved, tests run, reports printed. Three tabs: **Activity**, **PCs** and **Crashes**.',
      who: 'Developer (rank 5) only. It asks for your password first. Find it in your account menu or in Super admin.',
      anchors: [{ sel: '.av-sheet .own-title', place: 'append', small: true }],
      region: ['.av-sheet'],
      keywords: 'activity log pcs crashes who did what computer windows user version sign in stress test crash report',
      steps: [
        { t: 'Open it from your account menu (**Activity log**) or from **Super admin**. Confirm with your password.' },
        { t: 'On **Activity**, events are listed by day: time, PC, person, what happened, and a build code.' },
        { t: 'Narrow it with the filters: PC, Person, Build, What (sign-ins, stress tests and so on), Day and Words.' },
        { t: 'Click a row to open its details. Click a build code to filter by that build.' },
        { t: 'On **PCs**, see every PC that runs Neo Service: its Windows user, version, who used it last, last seen and first seen. Click a PC to see its activity.' },
        { t: 'On **Crashes**, see why the app stopped on a PC, and what was happening.' },
        { t: 'Press **Refresh** for the latest. **Show more** loads older events.' }
      ],
      signs: [
        { look: { kind: 'chip', tone: 'info', text: 'Sign-ins' }, name: 'Blue kind pill', means: 'A sign-in or sign-out.', match: '.av-row.k-sign-in .av-k, .av-row.k-sign-out .av-k' },
        { look: { kind: 'chip', tone: 'brand', text: 'Stress tests' }, name: 'Pink kind pill', means: 'A stress test, Neo Forge test or port test.', match: '.av-row.k-bench .av-k, .av-row.k-forge .av-k, .av-row.k-port .av-k' },
        { look: { kind: 'chip', tone: 'success', text: 'Reports' }, name: 'Green kind pill', means: 'A report printed or a build saved.', match: '.av-row.k-report .av-k, .av-row.k-ticket-save .av-k' },
        { look: { kind: 'chip', tone: 'warning', text: 'Timer left on' }, name: 'Amber kind pill', means: 'A build timer was left running when someone left.', match: '.av-row.k-timer-left .av-k' },
        { look: { kind: 'chip', tone: 'muted', text: 'Screens' }, name: 'Grey kind pill', means: 'Any other kind of event.', match: '.av-row .av-k' },
        { look: { kind: 'text', tone: 'warning', text: 'name *' }, name: 'Star next to a name', means: 'The event was sent by a different person than the one shown.', match: '.av-who em' }
      ],
      tips: [
        'Each PC sends its events every 30 seconds while someone is signed in. A PC that is off sends them next time.',
        'The bottom line says how many events this PC has waiting to send.'
      ],
      problems: [
        { q: '"The activity log needs server update v2.20."', a: 'The server has not had that update yet. Each PC keeps its events and sends them once it has. Nothing is lost.' },
        { q: '"Nothing matches."', a: 'Clear a filter or choose a wider day.' }
      ],
      related: ['admin.superadmin', 'acct.menu']
    }
  ]);
})();
