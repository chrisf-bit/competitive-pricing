# Package handover checklist (Rate Right xAPI package)

Run this **every time** before sending a `rate-right-xapi.zip` to the
client. It exists because two LMS-integration faults (progress not
persisting, completion not recording) once reached a handover package and
surfaced only in the live LMS. The automated gate below now makes that
class of failure unable to ship, but the live smoke test is still the
final human confirmation.

## 1. Automated contract gate (enforced - cannot be skipped)

`npm run build:xapi` runs `npm run verify:xapi` first and **aborts without
producing a zip** if any check fails. The checks run the real
`xapi.ts` + `persistence.ts` against a fake LRS and assert:

- resume is keyed by learner + course, **not** the per-launch registration
  (the progress-loss root cause);
- saved round stars survive a return;
- completion targets the launched activity id;
- a completion lost to an outage is buffered and **replayed on next
  launch**;
- mid-clearance resume lands back on the activity left, with results kept;
- an explicit reset clears the LRS resume document (fresh start is fresh).

To run the checks on their own without building a package:
`npm run verify:xapi` (should report `N passed, 0 failed`).

## 2. Bump the build marker

Bump the version string on the Splash (`src/screens/SplashScreen.tsx`,
the discreet bottom-right marker, e.g. `V7` -> `V8`). This is how a fresh
launch is distinguished from a cached old build. Tell the client the
marker to expect.

## 3. Build the package

`npm run build:xapi` -> produces `rate-right-xapi.zip` (gate runs first).
Rename to the version you're handing over (V8, ...).

## 4. Live-LRS smoke test (the step that was missing)

The app preview cannot exercise the LMS record store - these faults only
appear against a real LRS. Before handover, upload to **SCORM Cloud** (or
Docebo if available) and confirm, as a fresh learner:

1. Launch -> Splash shows the expected build marker.
2. **Progress:** complete ~2 rounds -> fully exit -> relaunch ->
   progress persists (lands on Round Select with stars, not the start).
3. **Clearance resume:** as a fresh learner, start clearance, finish a
   couple of activities, exit mid-clearance, relaunch -> resumes on the
   activity left, not the first one.
4. **Completion:** finish a run -> the lesson records as Completed, with a
   score.
5. **Reset:** on the Splash, "Reset progress" -> relaunch -> genuinely
   fresh (no carried-over clearance/stars).

Use a **new learner identity + a fresh/incognito browser** for a truly
clean run (resume now persists across launches by design, so the same
learner in the same browser carries state over).

## 5. Package hygiene

- Zip root contains `tincan.xml` and `index.html` (a Tin Can LMS needs the
  manifest at the root).
- No `review.*` files in the zip (the internal review tool must never ship
  to a learner package - `build:xapi` strips it, but confirm).

Only after 1-5 pass should the package go to the client.
