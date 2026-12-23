# Releasing Nightjar

## Install guide for friends

**Windows.** Download `Nightjar_x.y.z_x64-setup.exe` and run it. If Windows shows
"Windows protected your PC", choose **More info**, then **Run anyway**.

**Mac** (macOS 13 or later, Apple silicon or Intel). Download the `.dmg`, open it and
drag Nightjar into Applications. Until the app is signed with an Apple Developer
account, macOS blocks it the first time:

1. Open Nightjar and close the warning.
2. Go to **System Settings → Privacy & Security**, scroll down and choose **Open Anyway**.
3. Open it once more. After that it opens normally.

Only do this for a copy downloaded from this repository's Releases page. See
[Apple's instructions](https://support.apple.com/en-us/102445).

## Make a release

1. Set the same version in `app/package.json`, `app/src-tauri/Cargo.toml` and
   `app/src-tauri/tauri.conf.json` (`node scripts/check-release.mjs` in `app` checks it).
2. Commit, then push a matching tag: `v0.1.0` for version `0.1.0`.
3. `.github/workflows/release.yml` runs the tests and builds Windows, then Mac, into one
   **draft** release. Nothing is public yet.
4. Check the draft holds a `setup.exe`, a `.dmg`, an `.app.tar.gz`, the `.sig` files and
   one `latest.json` that names both Windows and Mac.
5. Install from the draft on each system and go through the list below.
6. Publish the draft. Installed copies find it on their next check. Leave "pre-release"
   off: the updater only sees the latest full release.

## Signing

There are three separate signatures.

- **Update signature.** `TAURI_SIGNING_PRIVATE_KEY` (a repository secret) proves an update
  came from us. Every installed copy trusts the public half in `tauri.conf.json`. If the
  private key is lost, installed copies can never update again, so keep a backup outside
  the repository.
- **Apple.** With no certificate the Mac app is signed "ad hoc" and needs Open Anyway. With
  a paid Apple Developer account, add these secrets and it opens with no warning:
  `APPLE_CERTIFICATE` (the Developer ID Application `.p12`, base64), `APPLE_CERTIFICATE_PASSWORD`,
  `APPLE_SIGNING_IDENTITY`, `APPLE_ID`, `APPLE_PASSWORD` (an app-specific password) and
  `APPLE_TEAM_ID`. No code changes.
- **Windows.** No Authenticode certificate, so SmartScreen may warn until enough people
  have installed it.

## Check before publishing

Use a test account or computer, never your own data.

- Clean install opens, setup appears once, and jobs arrive.
- Save a job, mark one applied, add a note, quit and reopen: all of it is still there.
- Import a CSV, undo it, export, and import the export back.
- Save a backup, change something, restore it.
- Close the window: the app stays in the menu bar or tray and opens again from there.
- Turn on alerts and confirm a test notification arrives.
- Update from the previous version: the new version opens with everything kept.
- Light and dark, and the smallest window size (1024 × 600).

## Workday collector

Workday shows GitHub's servers a bot check on most boards, so those listings are collected
from a Mac on a home connection and merged by the next hourly run.

```bash
mac-collector/install.sh
```

It runs at 9:25, 13:25, 17:25 and 21:25, or on waking if the Mac was asleep, from its own
copy of `main`. A full run takes about 50 minutes, and the Mac stays awake for it. A board that
suddenly lists far fewer roles needs three runs in a row before its missing jobs close. If the Mac is off, Workday jobs stay as they were and everything else keeps
updating. To stop it and delete its files:

```bash
mac-collector/install.sh --remove
```
