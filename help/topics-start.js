/* Help guides: getting started — the left supertab, signing in, ranks and roles, colours, and Help itself. */
(function () {
  'use strict';
  if (!window.NeoHelp) return;

  window.NeoHelp.addMany([
    {
      id: 'start.tour',
      module: 'start',
      title: 'A quick tour of Neo Service',
      summary: 'The **left supertab** is the strip of icons down the left edge. Each icon is a door to one part of the shop. You only see the doors you are allowed to open.',
      who: 'Everyone who signs in on a computer. What you see on the strip depends on your rank and roles.',
      keywords: 'tour left rail supertab menu navigation icons where is what is this app',
      before: [
        'The top of the window has your name (top right). Click it for your account: your work today, theme, PIN and **Sign out**.',
        'If an icon is missing, it is not a fault. That part is not for your role. Ask a lead if you think it should be.'
      ],
      steps: [
        { t: '**Overview** (four tiles). The day at a glance: what is late, who is waiting on whom, and every open job in one list. Leads and anyone with a Service or RMA role.' },
        { t: '**Customers** (headset). The call list: who to contact today and exactly what to tell them. For customer success staff and leads.' },
        { t: '**QC** (flask). New PC builds, and the checks on a machine coming back after a service. Anyone with a QC role.' },
        { t: '**Service** (wrench). Repairs, visits and remote help, from the counter to handover. Anyone with a Service role.' },
        { t: '**RMA** (open box). Warranty parts that go to the maker, and what comes back. Anyone with an RMA role.' },
        { t: 'A gap. Below it are the tools that belong to you, not to a job.' },
        { t: '**Bench** (gauge). The Testing Client: the builds given to you, one card each, to open the test console. QC staff and technicians.' },
        { t: '**Super admin** (shield with a star). Admin tools in one place. Developer (rank 5) only.' },
        { t: '**Help** (round ?). This help. It opens beside the screen so you can keep working. Press `F1` anywhere for the guide to the screen you are on.' },
        { t: '**Settings** (gear). This PC\'s options: theme, start screen, and for leads, people and QC limits.' }
      ],
      signs: [
        { look: { kind: 'icon', tone: 'brand', glyph: '◎' }, name: 'Overview icon', means: 'Four tiles. Opens the Overview.', match: '#app-rail .rail-item[data-section="overview"]' },
        { look: { kind: 'icon', tone: 'brand', glyph: '☎' }, name: 'Customers icon', means: 'A headset. Opens the Customers call list.', match: '#app-rail .rail-item[data-section="care"]' },
        { look: { kind: 'icon', tone: 'brand', glyph: '🧪' }, name: 'QC icon', means: 'A lab flask. Opens QC: new builds and QC after a service.', match: '#app-rail .rail-item[data-section="builds"]' },
        { look: { kind: 'icon', tone: 'brand', glyph: '🔧' }, name: 'Service icon', means: 'A wrench. Opens the Service board.', match: '#app-rail .rail-item[data-section="service"]' },
        { look: { kind: 'icon', tone: 'brand', glyph: '📦' }, name: 'RMA icon', means: 'An open box. Opens the RMA board for warranty parts.', match: '#app-rail .rail-item[data-section="rma"]' },
        { look: { kind: 'icon', tone: 'brand', glyph: '⚗' }, name: 'Bench icon', means: 'A gauge. Opens the Testing Client full screen. Its tooltip says "Open the Testing Client".', match: '#app-rail .rail-item[data-section="bench"]' },
        { look: { kind: 'icon', tone: 'brand', glyph: '★' }, name: 'Super admin icon', means: 'A shield with a star. Developer (rank 5) only.', match: '#app-rail .rail-item[data-section="superadmin"]' },
        { look: { kind: 'icon', tone: 'brand', glyph: '?' }, name: 'Help icon', means: 'A round ?. Opens Help beside the screen. Same as pressing `F1`.', match: '#app-rail .rail-item[data-section="help"]' },
        { look: { kind: 'icon', tone: 'brand', glyph: '⚙' }, name: 'Settings icon', means: 'A gear. Opens Settings for this PC.', match: '#app-rail .rail-item[data-section="settings"]' },
        { look: { kind: 'icon', tone: 'brand', glyph: '●' }, name: 'Filled icon square + glowing bar', means: 'This is the screen you are on. The bar slides beside it when you move.', match: '#app-rail .rail-item.active, #app-rail .rail-indicator' },
        { look: { kind: 'dot', tone: 'danger' }, name: 'Red dot on a rail icon', means: 'Something there needs you. Hover the icon: the tooltip says "something needs you". On QC, Service and RMA it means a customer question is waiting for your desk. On Customers it means people are still waiting to be contacted.', match: '#app-rail .rail-item.has-alert' }
      ],
      tips: [
        'Small round **?** buttons sit next to titles all over the app. Click one for a short answer and a link to the full guide.',
        'Not sure what a tiny dot or chip means? Open Help and press **Point at anything**, then click it. Or look in **Signs & colours**.',
        'The strip remembers where you were. Go to Settings and back, and your list is still scrolled where you left it.',
        'Your first screen when you sign in follows your role. You can choose another in **Settings** → **General** → **Start screen**.'
      ],
      related: ['start.help', 'start.roles', 'start.colours', 'acct.menu']
    },

    {
      id: 'start.signin',
      module: 'start',
      title: 'Signing in',
      summary: 'Start the app, wait a few seconds on the splash, then sign in with your Neo Tokyo email and PIN. If you signed in before, the app may take you straight in.',
      who: 'Anyone with a Neo Tokyo staff login.',
      screen: 'login-screen',
      anchors: [{ sel: '#login-screen .login-card h2', place: 'append', small: true }],
      region: ['#login-screen .login-card'],
      keywords: 'login log in sign in pin email password splash start forgot reset wrong incorrect offline',
      before: [
        'Your email and PIN are given to you by the IT department. The same PIN signs you in to Neo Service, the NeoHR phone app and the staff website.',
        'You need the internet. Without it you cannot sign in the first time.'
      ],
      steps: [
        { t: 'Open Neo Service. A splash screen shows the logo and a line such as `Loading local database…` or `Syncing tickets…`. It stays for a few seconds. Just wait.' },
        { t: 'On **Staff Sign-In**, type your email.' },
        { t: 'Type your PIN. The dots hide it as you type.' },
        { t: 'Press **Sign In**. The button says `Signing in…` for a moment.' },
        { t: 'The app opens on your home screen. Leads land on **Overview**. Others land on the screen for their role.', tip: 'Signing in on a shared PC? Always use **Sign out** from your name (top right) when you leave, so the next person starts clean.' }
      ],
      signs: [
        { look: { kind: 'text', tone: 'danger', text: 'Incorrect email or PIN.' }, name: 'Red message under the PIN box', means: 'The email or PIN is not right. Check for a typo and try again.', match: '#login-error' },
        { look: { kind: 'text', tone: 'muted', text: 'Syncing tickets…' }, name: 'Splash status line', means: 'The app is getting ready. It changes as each step finishes.', match: '#splash-status-text' }
      ],
      problems: [
        { q: '"Incorrect email or PIN."', a: 'Check the email for typos and the PIN for a wrong digit. If it still fails, ask the IT department to reset your PIN.' },
        { q: '"No cloud connection — check your internet and restart."', a: 'The PC is offline. Fix the connection, close the app and open it again.' },
        { q: '"Your account isn\'t set up yet or has been deactivated. Contact the admin."', a: 'Your login exists but is not switched on for staff. Ask the admin to set you up.' },
        { q: 'A message says it could not confirm my module access', a: 'The app used what it remembered from your last sign-in. A role you were given today may show after you sign out and back in.' },
        { q: 'I am on a screen that only says Welcome', a: 'See **If you only see the Welcome screen**.' },
        { q: 'A window says "Administrator Privileges Required"', a: 'Right-click the Neo Service icon and choose **Run as administrator**. The app needs it to read temperatures.' }
      ],
      tips: [
        'The app is one copy at a time. Opening it a second time just brings the first one to the front.'
      ],
      related: ['start.tier', 'acct.menu', 'start.roles']
    },

    {
      id: 'start.tier',
      module: 'start',
      title: 'If you only see the Welcome screen',
      summary: 'The **Welcome** screen means your account has no workspace on this computer. Your work is on the staff website or on your phone. Nothing is wrong with your login.',
      who: 'Staff with no module role (they work on the web portal), and technicians who work from the phone app.',
      screen: 'tier-notice-screen',
      anchors: [{ sel: '#tier-notice-screen .login-card h2', place: 'append', small: true }],
      region: ['#tier-notice-screen .login-card'],
      keywords: 'welcome notice phone only technician web portal nothing opens blank neohr app',
      steps: [
        { t: 'Read the message under **Welcome, <your name>**.' },
        { t: 'If it says your workspace is on the **web portal**, sign in at the address shown, in a browser.' },
        { t: 'If it says your jobs are on your phone, open the **NeoHR** app. Your assigned tickets are there. Neo Service on the computer is for the office and senior technicians.' },
        { t: 'Press **Sign out** when you are done, so the next person can sign in.' }
      ],
      problems: [
        { q: 'I should be able to open Service (or another screen)', a: 'Roles are set by a lead in **Settings** → **People & access**. After they change it, sign out and back in. If you have the wrong role, ask them.' },
        { q: 'I was fine yesterday and now I see this', a: 'Your access may have changed. The server may also be slow: sign out, sign in again and wait a few seconds.' }
      ],
      related: ['start.signin', 'start.roles']
    },

    {
      id: 'start.roles',
      module: 'start',
      title: 'Ranks and roles',
      summary: 'Two things decide what you can open: your **rank** (1 to 5) and your **roles** in each part of the shop (**Desk**, **Tech**, **Lead**). They only decide what you see. They never change your work.',
      who: 'Everyone. A lead (rank 4 or 5) sets roles in Settings → People & access.',
      keywords: 'tier rank role desk tech lead pool phone only edition customer success who can open permission access',
      before: [
        'You will not see your rank on screen. It is kept inside on purpose.',
        'A change to your roles reaches you the next time you sign in or restart the app.'
      ],
      steps: [
        { t: '**Rank 1–2:** day-to-day staff. You open the parts your roles allow. Rank 2 (a bench technician with no other role) lands on **Bench**.' },
        { t: '**Rank 3:** a lead in every part. You can open Overview, QC, Service and RMA, and you set priorities and waive fees where the screens offer it.' },
        { t: '**Rank 4:** a lead who also manages people: roles, pools and presets in Settings.' },
        { t: '**Rank 5:** the developer. Also sees Super admin and the owner tools.' },
        { t: '**Desk:** takes work in, moves it on and assigns it. **Tech:** does the work, and can assign it too. **Lead:** can also set priority and waive fees.' },
        { t: 'Each part has its own role: **Service**, **RMA**, **QC**. A person can be Desk in Service and have no role in RMA.' },
        { t: '**Pools** are a list of who usually takes builds and who takes service jobs. A pool is about who gets jobs. It does not open any screen.' },
        { t: '**Phone-only technicians** have a role and a pool, so jobs are still given to them. But they work in the NeoHR app, so nothing opens on the computer for them.' },
        { t: '**Customer success edition:** if your designation says customer success, care, relations or support, you land on **Customers**. Overview and Bench are left off your strip. It hides doors and never opens one.' }
      ],
      signs: [
        { look: { kind: 'chip', tone: 'muted', text: 'Service: Desk' }, name: 'Role tag in the People list', means: 'The person\'s role in that part: Desk, Tech, Lead, or a dash for none.', match: '#settings-ops-people-list .q-role' },
        { look: { kind: 'chip', tone: 'muted', text: 'Lead (auto)' }, name: 'Lead (auto)', means: 'Rank 3 and up are leads everywhere automatically.', match: '#settings-ops-people-list .q-role.is-auto' },
        { look: { kind: 'chip', tone: 'brand', text: 'Builds pool' }, name: 'Pool tag', means: 'This person usually takes builds, or service jobs.', match: '#settings-ops-people-list .q-role.is-pool' }
      ],
      tips: [
        'Tier 3 and above are not in a pool unless someone puts them in one. A lead can open everything and still not be given jobs.'
      ],
      problems: [
        { q: 'A door is missing from my strip', a: 'You have no role there. Ask a lead (rank 4 or 5) to add it in **Settings** → **People & access**, then sign out and in.' },
        { q: 'I can see a screen but a button inside is off', a: 'The button needs a higher role (often Lead). The guide for that screen says who can use it.' }
      ],
      related: ['start.tour', 'acct.settings', 'start.tier']
    },

    {
      id: 'start.colours',
      module: 'start',
      title: 'The colours the whole app uses',
      summary: 'Colours mean the same thing everywhere. **Red** is late or wrong, **amber** is waiting or close, **green** is done, **blue** is in progress, **pink** is the app\'s own colour, **violet** is somebody outside, **grey** is nothing to do.',
      who: 'Everyone.',
      keywords: 'colour color red amber green blue pink violet grey gray meaning dot toast legend late urgent',
      before: [
        'Colour is never the only clue. A late row also says `late`; a dot has a tooltip; every message has words.',
        'Your **Accent colour** (Settings → Appearance) changes the pink to another colour. The meaning of red, amber and green does not change.'
      ],
      steps: [
        { t: '**Red** means act now: late, past its date, an error, or something needs you.' },
        { t: '**Amber** means waiting or getting close: waiting on the customer, a warning, or under 24 hours left.' },
        { t: '**Green** means done or fine: finished, passed, connected, ready.' },
        { t: '**Blue** means in progress, for example a build being made.' },
        { t: '**Pink** (or your accent) is the app: buttons, highlights, the screen you are on, and the Service kind of work.' },
        { t: '**Violet** means the ball is with somebody outside the shop: a supplier or courier.' },
        { t: '**Grey** means closed, finished long ago, or not available.' }
      ],
      signs: [
        { look: { kind: 'dot', tone: 'danger' }, name: 'Red dot on the left strip', means: 'Something in that part needs you. Hover for the tooltip.', match: '#app-rail .rail-item.has-alert' },
        { look: { kind: 'chip', tone: 'danger', text: 'late' }, name: 'Red = late', means: 'Past its date or past the time it should take.', match: '#ov-list .ov-row.is-late .ov-age, .ov2-late' },
        { look: { kind: 'chip', tone: 'warning', text: 'Waiting' }, name: 'Amber = waiting or close', means: 'Waiting on the customer, or a deadline is under 24 hours away.', match: '#ov-list .ov-ball-customer' },
        { look: { kind: 'chip', tone: 'success', text: 'Done' }, name: 'Green = done', means: 'Finished, passed, connected or ready.' },
        { look: { kind: 'chip', tone: 'info', text: 'Build' }, name: 'Blue = in progress / a build', means: 'In progress. On the Overview, blue marks new PC builds.', match: '#ov-list .k-build .ov-chip' },
        { look: { kind: 'chip', tone: 'brand', text: 'Service' }, name: 'Pink = the app\'s own colour', means: 'Buttons, the screen you are on, and Service work on the Overview.', match: '#ov-list .k-service .ov-chip' },
        { look: { kind: 'chip', tone: 'violet', text: 'Supplier' }, name: 'Violet = somebody outside', means: 'The ball is with a supplier, a service centre or a courier.', match: '#ov-list .ov-ball-third_party' },
        { look: { kind: 'chip', tone: 'muted', text: 'Closed' }, name: 'Grey = nothing to do', means: 'Closed or finished.', match: '#ov-list .ov-ball-nobody' },
        { look: { kind: 'bar', tone: 'brand' }, name: 'Glowing bar beside a rail icon', means: 'The screen you are on.', match: '#app-rail .rail-indicator' },
        { look: { kind: 'text', tone: 'info', text: 'ℹ️ …' }, name: 'Toast with a pink edge (info)', means: 'A note. It slides in at the top right and goes after a few seconds.', match: '.neo-toast-info' },
        { look: { kind: 'text', tone: 'success', text: '✅ …' }, name: 'Toast with a green edge (success)', means: 'It worked.', match: '.neo-toast-success' },
        { look: { kind: 'text', tone: 'warning', text: '⚠️ …' }, name: 'Toast with an amber edge (warning)', means: 'Take care, or it only half worked. Read the words.', match: '.neo-toast-warning' },
        { look: { kind: 'text', tone: 'danger', text: '⛔ …' }, name: 'Toast with a red edge (error)', means: 'It did not work. Read the words. Some stay until you press ×.', match: '.neo-toast-error' },
        { look: { kind: 'chip', tone: 'muted', text: 'Checking for updates…' }, name: 'Update pill (grey)', means: 'The app is checking for a new version. The pill is next to NEO SERVICE at the top.', match: '#update-status-pill' },
        { look: { kind: 'chip', tone: 'brand', text: 'Update v1.23 found' }, name: 'Update pill (pink)', means: 'A new version is ready. Click the pill to download it. While it downloads it shows a percentage.', match: '#update-status-pill.is-available, #update-status-pill.is-downloading' },
        { look: { kind: 'chip', tone: 'success', text: 'Update ready — restart to install' }, name: 'Update pill (green)', means: 'Downloaded. Click it to restart and install. Save your work first.', match: '#update-status-pill.is-ready' },
        { look: { kind: 'chip', tone: 'danger', text: 'Update check failed' }, name: 'Update pill (red)', means: 'The check failed, often a bad connection. Try again in a minute from **Check for updates**.', match: '#update-status-pill.is-error' }
      ],
      tips: [
        'Themes change the look, not the meaning. Light, Dark, Sand and Midnight all use red, amber and green the same way.'
      ],
      related: ['overview.screen', 'start.help', 'acct.notify']
    },

    {
      id: 'start.help',
      module: 'start',
      title: 'Using Help',
      summary: 'Help is here when you need it. Click a small **?**, press `F1`, or open **Help** on the left strip. You can search, and you can point at anything to ask what it is.',
      who: 'Everyone.',
      keywords: 'help question mark f1 search point at anything print guide show buttons hide signs colours',
      steps: [
        { t: 'Click a small round **?** next to a title. A short card opens: the quick answer and **Read the full guide**.' },
        { t: 'Press `F1` on any screen. Help opens beside the screen at the guide for the screen you are on. Your work stays in view.' },
        { t: 'Or click **Help** (the round ? on the left strip).' },
        { t: 'Type in **Search help** at the top. Try the label of a button, a colour such as "red", or what you want to do, such as "assign" or "print".' },
        { t: 'Under **On this screen** you see the guides for what is open. Below are all the guides, grouped by part of the shop.' },
        { t: 'Press **Point at anything** (bottom of the panel, or on the Help home). The screen goes into explain mode. Click any button, icon, dot or colour and Help tells you what it is. **Nothing you click will happen.** Press `Esc` or **Done (Esc)** to stop.' },
        { t: 'Open **Signs & colours** for one list of every dot, chip, icon and colour in the app.' },
        { t: 'In a guide, press **Print this guide** to print it. Use it for the wall by the bench.' },
        { t: 'Tick or untick **Show the ? buttons** (bottom of the panel) to show or hide the small ? buttons on this PC.' }
      ],
      signs: [
        { look: { kind: 'btn', tone: 'brand', text: '?' }, name: 'Small round ? button', means: 'Click for a short answer about the part of the screen next to it.', match: '.nh-q' },
        { look: { kind: 'icon', tone: 'brand', glyph: '?' }, name: 'Help on the left strip', means: 'Opens the Help panel.', match: '#app-rail .rail-item[data-section="help"]' }
      ],
      tips: [
        'Hiding the ? buttons does not turn Help off. `F1` and the Help item on the strip still work.',
        'A guide may describe a button you cannot use. It says who can.',
        'Nothing in Help reads or changes your tickets.'
      ],
      problems: [
        { q: 'I cannot find a ? button on a screen', a: 'Check **Show the ? buttons** is ticked at the bottom of the Help panel. Some screens have no ? yet. Press `F1` anyway.' },
        { q: 'I pressed Point at anything and now nothing works', a: 'That is the point: clicks explain instead of act. Press `Esc` to go back.' }
      ],
      related: ['start.tour', 'start.colours']
    }
  ]);
})();
