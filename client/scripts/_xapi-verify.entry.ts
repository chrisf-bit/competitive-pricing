/*
 * Local verification of the LMS fixes (no SCORM Cloud / Docebo needed).
 * The banner in _xapi-verify.mjs shims window / localStorage / fetch and a
 * fake in-memory LRS (globalThis.__lrs) with launch params on the URL. We
 * then run the REAL xapi.ts + persistence.ts against it and assert:
 *   1. the resume State doc is NOT keyed by registration (the progress-loss bug)
 *   2. resume round-trips the saved roundStars
 *   3. the completion statement targets the launched activity id
 *   4. a statement lost to an LRS outage is buffered and replayed next launch
 */
import { savePersistedState, loadResumeState, clearPersistedState } from '../src/util/persistence';
import {
  xapiCompleted,
  xapiClearancePassed,
  xapiInitialized,
  isXapiLaunch,
} from '../src/util/xapi';
import { createInitialState } from '../src/engine/gameEngine';

const g = globalThis as unknown as {
  __lrs: {
    state: Map<string, string>;
    statements: Array<Record<string, unknown>>;
    calls: Array<{ url: string; method: string }>;
    failPost: boolean;
  };
  localStorage: { getItem(k: string): string | null; removeItem(k: string): void };
};

const ACT = 'https://docebo.test/course/123';
const BUFFER_KEY = 'rateRight:xapi:buffer';
const tick = () => new Promise((r) => setTimeout(r, 25));

let pass = 0;
let fail = 0;
function ok(name: string, cond: boolean) {
  if (cond) {
    pass++;
    console.log('  ✓', name);
  } else {
    fail++;
    console.log('  ✗ FAIL:', name);
  }
}

function verbOf(s: Record<string, unknown>): string | undefined {
  const v = s.verb as { display?: Record<string, string> } | undefined;
  return v?.display?.['en-US'];
}

async function run() {
  console.log('isXapiLaunch =', isXapiLaunch());

  // ── 1 + 2: resume State key excludes registration, and round-trips ──
  const st = createInitialState();
  st.roundStars = { 1: 3, 2: 2, 3: 1 };
  g.__lrs.calls.length = 0;
  savePersistedState(st);
  await tick();
  const putCall = g.__lrs.calls.find(
    (c) => c.url.includes('/activities/state') && c.method === 'PUT',
  );
  ok('resume document is written to the LRS', !!putCall);
  ok(
    'resume key EXCLUDES registration (the progress-loss root cause)',
    !!putCall && !putCall.url.includes('registration='),
  );
  ok(
    'resume key is scoped to activity + agent (stable across launches)',
    !!putCall && putCall.url.includes('activityId=') && putCall.url.includes('agent='),
  );
  const resumed = await loadResumeState();
  ok(
    'resume returns the saved roundStars on return',
    !!resumed && JSON.stringify(resumed.roundStars) === JSON.stringify({ 1: 3, 2: 2, 3: 1 }),
  );

  // ── 3: completion targets the LAUNCHED activity id ──
  g.__lrs.statements.length = 0;
  xapiCompleted(100);
  await tick();
  const comp = g.__lrs.statements.find((s) => verbOf(s) === 'completed');
  ok('completion statement is sent', !!comp);
  ok(
    'completion targets the launch activity_id (what Docebo completes on)',
    !!comp && (comp.object as { id?: string }).id === ACT,
  );

  // ── 4: a statement lost to an LRS outage is not lost - replayed next launch ──
  g.__lrs.statements.length = 0;
  g.localStorage.removeItem(BUFFER_KEY);
  g.__lrs.failPost = true; // LRS is "down"
  xapiClearancePassed(85);
  await tick();
  const landedWhileDown = g.__lrs.statements.length;
  const bufferedRaw = g.localStorage.getItem(BUFFER_KEY);
  const bufferedCount = bufferedRaw ? (JSON.parse(bufferedRaw) as unknown[]).length : 0;
  ok(
    'during an outage the statement is buffered, not dropped',
    landedWhileDown === 0 && bufferedCount >= 1,
  );

  g.__lrs.failPost = false; // LRS recovers
  xapiInitialized(); // next launch -> flushBuffer()
  await tick();
  const replayed = g.__lrs.statements.find((s) => verbOf(s) === 'passed');
  const bufAfterRaw = g.localStorage.getItem(BUFFER_KEY);
  const bufAfter = bufAfterRaw ? (JSON.parse(bufAfterRaw) as Array<Record<string, unknown>>) : [];
  ok('the buffered statement is replayed to the LRS on the next launch', !!replayed);
  ok(
    'the replayed statement is cleared from the buffer once confirmed',
    !bufAfter.some((s) => verbOf(s) === 'passed'),
  );

  // ── 5: clearance progress persists (resume lands on the activity left) ──
  const mid = createInitialState();
  mid.screen = 'l0-email-audit'; // partway through clearance (Call Audit)
  mid.level0Progress.knowledgeCheckResults = [
    { itemId: 'A1', correct: true, attempts: 1 },
    { itemId: 'A2', correct: false, attempts: 1 },
  ];
  savePersistedState(mid); // not cleared -> clearance resume point is stored
  await tick();
  const midResume = await loadResumeState();
  const rebuilt = createInitialState({
    learnerProfile: midResume!.learnerProfile,
    level0Cleared: midResume!.level0Cleared,
    level0ClearedForRegime: midResume!.level0ClearedForRegime,
    roundStars: midResume!.roundStars,
    resumeScreen: midResume!.level0ResumeScreen,
    knowledgeCheckResults: midResume!.level0KnowledgeCheckResults,
  });
  ok(
    'mid-clearance resume lands back on the activity left, not the start',
    rebuilt.screen === 'l0-email-audit',
  );
  ok(
    'completed knowledge-check results are preserved on resume',
    rebuilt.level0Progress.knowledgeCheckResults.length === 2,
  );

  // ── 6: an explicit reset clears the LRS state doc (not just localStorage) ──
  // The resume doc is no longer self-clearing on relaunch, so reset MUST
  // actively delete it - otherwise the Splash "Reset progress" button and
  // the tester fresh-start path would silently do nothing in an LMS.
  const toClear = createInitialState();
  toClear.roundStars = { 1: 3 };
  savePersistedState(toClear);
  await tick();
  clearPersistedState();
  await tick();
  const afterReset = await loadResumeState();
  ok('reset clears the LRS resume document (fresh start really is fresh)', afterReset === null);

  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

run();
