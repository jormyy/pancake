# Notifications and settings

Managers edit their profile, choose appearance, manage league membership, and control notifications.

## Sub-features

- `settings-profile` edits display and team names.
- `settings-theme` changes appearance.
- `settings-notifications` saves notification categories and delivery preferences.
- `settings-leagues` creates, joins, and switches leagues.
- `settings-password` changes the disposable account’s password.

## How to get to it (user POV)

- Select Profile from main navigation or the profile menu.
- Profile → Notification settings, Create a league, Join a league, or Change password.
- Use the league switcher to select another joined league.

## Driving it with agent-browser

Preconditions:

- Require a seeded manager. The app has notification preferences and push destinations; it has no in-app inbox.

- **Profile.** Select Profile, then Edit. Fill `[aria-label="Display name"]` and `[aria-label="Team name"]`; save and reload. Require both names and matching stored rows.
- **Theme.** Change the `Theme` control through Light, Dark, and Match device. Reload each choice and inspect the visible colors.
- **Notifications.** Select `Notification settings`. Snapshot the actual switches, toggle one category, leave, and reopen. Require persisted choice and its stored preference.
- **Desktop Web Push.** Run `node tools/verify/push.mjs "$EVIDENCE"` twice and require both passes in `push-receipt.json`: each opted-in seed has a stored subscription and displayed real event notification with no Pancake app tab open, delivered web outbox rows, and the control seed has no subscription or notification. Pass two swaps seed roles. Launch supplies private per-run VAPID keys. The journey uses throwaway Chrome profiles, real sign-in, and visible controls.
- **iPhone-sized WebKit push setting.** Run `node tools/verify/webkit-push.mjs "$EVIDENCE"` and require `webkit-push-receipt.json` to pass. It drives standalone WebKit at 390×844 and requires: **Turn on** reaches consent and a browser-held, server-confirmed On state; reload stays On; a deliberate database loss re-registers silently; denied, dismissed, registration-failure, and iPhone-browser-tab states each show a next step and never On; a second device stays enrolled after the first turns off; sign-out detaches the old account and the next account starts off; replacing an expired session removes the old account's browser subscription and server row without enrolling the next account. The receipt separates emulated browser surfaces (standalone mode, permission answers, PushManager objects) from real app, API, and database behavior, states that it is not iOS delivery, and lists the five 390×844 state screenshots saved beside it.
- **Leagues.** Choose Create a league, complete the displayed fields, and submit. Require the new league and membership. Join it as another disposable manager through its invite code, then switch back to the baseline league.
- **Password.** Use Change password on a disposable account. Sign out and sign in with the new value. Never change a real account.
- **Widths.** At 375×812, reach the last setting and the save/submit controls without clipping.

## Gotchas

- Chromium does not prove iOS home-screen push permission or notification delivery. iOS simulators on this Mac fail Home Screen Web Push because iOS 27.2 terminates `webpushd` at launch with a launch-constraint violation and iOS 26.5 rejects the web clip origin for missing permissions, even over trusted HTTPS. iPhone push needs a physical iPhone.
- Password and membership changes affect later journeys. Use separate disposable accounts or recreate the run.
