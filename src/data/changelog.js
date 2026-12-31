// What changed, in each release — for the operator, not for developers.
// Shown on the HELP tab under WHAT'S NEW (latest few), each with the date it
// was released and the date it reached THIS device.
//
// Newest first. Every release adds an entry at the top: tests/unit/
// changelog.test.js fails if the newest entry is not the version in
// package.json, so this list cannot quietly go stale.
//
// Part of the original work of Cpl Angeles-Gonzalez, Ezekiel S., USMC.
// Project signature: HFCALC-AG-EZK-USMC-v1

export const CHANGELOG = [
  {
    version: '1.69.0', date: '2026-12-31', title: 'Better advice up close, and saved sites',
    notes: [
      'Short shots: the advice now says VERTICAL antennas at both ends. It used to say a low horizontal wire, which does not work for ground wave. Past about 30 km on land the app now switches you to NVIS, with a wire height that fits your frequency.',
      'Solar readings work again. NOAA changed its format and the app had been running on a guess, or on an old reading marked LIVE.',
      'Thousands of fake hills are gone from the terrain map, including a 3,000 m one in San Diego harbor.',
      'Night mode is really red now.',
      'New: SAVE SITE under each location. Name a place once, then pick it for either station.',
      'Also fixed: comm cards print the right wire lengths, UPDATE NOW never deletes the copy you have, two open copies no longer erase each other\u2019s shots, your frequency, power and wire are remembered, and grids near the equator are accepted.',
    ],
  },
  {
    version: '1.68.0', date: '2026-12-08', title: 'Asked once',
    notes: [
      'The user-list card no longer asks the same person again. On iPhone it appears in the Home Screen app, not in a Safari tab. iPhone keeps the two apart, and Safari can forget an answer after a week.',
      'New on the card: I\u2019M ALREADY ON THE LIST, for anyone who answered on another phone or in Safari.',
    ],
  },
  {
    version: '1.67.0', date: '2026-11-12', title: 'Optional user list',
    notes: [
      'On first open: \u201cWho\u2019s using the app?\u201d \u2014 name, rank, unit and MOS, every box optional, sent once so the author can see which units and MOSs use it.',
      'SKIP \u2014 STAY ANONYMOUS sends nothing and does not ask again. Skipped and changed your mind? HELP \u2192 User List.',
    ],
  },
  {
    version: '1.66.0', date: '2026-11-12', title: 'Android installs count',
    notes: [
      'The install count now includes the Android and Windows apps. Before, it only saw the website.',
      'Ready to switch on: an optional "Who\u2019s using the app?" card (name, rank, unit, MOS, every box optional) with a clear SKIP. It appears once the author\u2019s form is set up.',
    ],
  },
  {
    version: '1.65.0', date: '2026-11-07', title: 'Tested on a real Android phone',
    notes: [
      'Android app: EXPORT now opens the share menu, so you can send a comm card or the truth log to Messages, Gmail, Notes or Drive. It used to say DOWNLOADED and save nothing.',
      'Android app: the DAGR photo scan works. It used to hang on "Scanning…" forever. Any scan that fails now says so within a minute.',
      'Switching from an old Android APK? EXPORT does not work in those, so screenshot or write down the saved shots you want before uninstalling.',
      'Windows app: it now tells you when an update is out, and the installer has its own download page.',
      'Every update is now checked on an Android phone (an emulator) before it is published.',
    ],
  },
  {
    version: '1.64.0', date: '2026-11-06', title: 'Android app: one public download',
    notes: [
      'Android APK users only (iPhone and web app: nothing to do): the Android app now has one public download page and a permanent signing key, so future updates install over the top and keep your data. Switching from an older APK needs one uninstall — export your saved shots first.',
      'New space-weather readings now update the frequency answers straight away.',
      'The compass stops using the sensor while you are on another tab (saves battery).',
      'Scanning a DAGR photo twice quickly can no longer fill in the older photo’s grid.',
    ],
  },
  {
    version: '1.63.0', date: '2026-10-29', title: 'Android app fixes',
    notes: [
      'The Android app builds again (it had stopped on 1 Oct when GitHub changed its build machines).',
      'Inside the Android app the QR now opens the plan on any phone — it had encoded a link that only worked on the phone that made it.',
      'The Android app says it is installed and works offline, stops offering INSTALL, and when a newer version is out points you to the new APK.',
      'Android Settings → Apps now shows the real version number.',
    ],
  },
  {
    version: '1.62.0', date: '2026-10-29', title: 'Re-run a saved shot',
    notes: [
      'RECALC on any saved shot puts its plan back into PLAN (grids, frequency, wire, power, month) and runs it again on today’s data.',
      'The QR code now scrolls under the header and the bottom tabs instead of over them.',
      'Night mode: the bottom tabs stay at the bottom of the screen (they had dropped to the very end of the page).',
      'The 24-hour forecast now accounts for geomagnetic storms, the same as the Frequency Check.',
    ],
  },
  {
    version: '1.61.0', date: '2026-10-08', title: 'What’s new',
    notes: [
      'This list: the last few updates, what they changed, and when each reached this device.',
    ],
  },
  {
    version: '1.60.0', date: '2026-10-06', title: 'Tabs along the bottom',
    notes: [
      'PLAN, TOOLS and HELP tabs. PLAN goes straight to the job: your station, target, antenna settings, CALCULATE.',
      'A NEXT row under the answer jumps to the compass, save/QR, the truth log, the forecast or SOI.',
      'HELP has a “where is everything” list. Offline status and INSTALL moved to the header.',
    ],
  },
  {
    version: '1.59.0', date: '2026-10-06', title: 'Is it safe to lose signal?',
    notes: [
      'The app says whether it is saved for offline use: saving, ready, or that the phone refused (usually storage full).',
    ],
  },
  {
    version: '1.58.1', date: '2026-10-06', title: 'Install count fix',
    notes: ['The crash-recovery screen no longer makes a phone count as a second install.'],
  },
  {
    version: '1.58.0', date: '2026-10-02', title: 'Whole-world terrain, offline',
    notes: [
      'Detailed (~4 km) terrain for every continent now ships inside the app and works with no signal. A one-time ~36 MB download.',
    ],
  },
  {
    version: '1.57.0', date: '2026-10-02', title: 'Detailed terrain',
    notes: [
      'Terrain went from ~28 km to ~4 km detail. Base heights and nearby ridges are much more accurate.',
    ],
  },
  {
    version: '1.56.0', date: '2026-10-02', title: 'Real terrain, both ends',
    notes: [
      'Mountains now come from real elevation data, not hand-drawn boxes.',
      'A ridge beside the FAR station is now checked too, not just one beside you.',
    ],
  },
  {
    version: '1.55.0', date: '2026-10-01', title: 'Field reports to a spreadsheet',
    notes: ['Truth-log results can go to the author’s results sheet automatically (opt-in, no grids by default).'],
  },
];
