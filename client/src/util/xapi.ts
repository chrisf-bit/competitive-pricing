/**
 * xAPI (Tin Can) runtime - launch-parameter discovery, statement
 * emission, and State-API persistence.
 *
 * The LMS launches the package with the LRS parameters on the content
 * URL query string (endpoint, auth, actor, registration, activity_id).
 * We read them here, POST statements to the LRS one at a time (so a
 * single rejected statement can never drop the others), and persist the
 * resume slice through the xAPI State API (no size cap, unlike SCORM
 * suspend_data). Outside a launch (dev / direct open) everything no-ops
 * safely and persistence falls back to localStorage.
 *
 * Proven end to end on the target LMS: statements POST, replay appends,
 * and a `completed` against the launched activity marks the lesson done.
 */

const XAPI_VERSION = '1.0.2'; // target LRS caps at 1.0.2; 1.0.3 is rejected
// Activity-id root + object-id namespace. Bumped to -v2 so this package is a
// fresh xAPI identity: Docebo tracks it independently of any earlier Rate
// Right upload (prior test progress/completion keyed to the old id no longer
// bleeds into a new course), and resume State docs (scoped activity+agent)
// start clean. Must match the <activity id> in public/tincan.xml.
const NS = 'https://booking.com/xapi/rate-right-v2'; // object-id namespace
const EXT = 'https://booking.com/xapi/ext'; // extension-key namespace
const ADL = 'http://adlnet.gov/expapi/verbs';
const ACT = 'http://adlnet.gov/expapi/activities';
const CMII = `${ACT}/cmi.interaction`;
const COURSE = `${ACT}/course`;

// ───────── Rollback switch ─────────
// The HIGH-LEVEL statement set (initialized, clearance passed, round
// completed, level milestones, completed) ALWAYS fires - that set is the
// proven-in-Docebo baseline and drives LMS completion + score.
// EMIT_GRANULAR additionally fires the fine-grained trail: one `answered`
// per conversation decision, one per clearance knowledge-check item, and
// an `attempted` per round start. Flip this to `false` (and rebuild) to
// roll back to the high-level-only package. `?granular=0` on the launch
// URL disables it at runtime without a rebuild, for a side-by-side check
// in the same build.
const EMIT_GRANULAR: boolean = (() => {
  try {
    const q = new URLSearchParams(window.location.search);
    if (q.get('granular') === '0') return false;
  } catch {
    /* no window / no query - default on */
  }
  return true;
})();

/** Whether the granular decision/item/round-started trail is emitting. */
export function granularEnabled(): boolean {
  return EMIT_GRANULAR;
}

export type XapiActor = {
  objectType?: string;
  name?: string;
  mbox?: string;
  openid?: string;
  account?: unknown;
};

type Launch = {
  endpoint: string;
  auth: string;
  registration: string;
  activityId: string;
  /** Whether the LMS actually passed an activity id on the launch URL.
   *  Completion can only be recorded by the LMS against the real launched
   *  activity, so if this is false we're on the namespace fallback and the
   *  LMS may not flip the lesson to Completed. */
  activityIdProvided: boolean;
  actor: XapiActor | null;
};

// The LMS passes the actor with mbox/name as arrays, which is not a
// conformant Agent (they must be single strings). Collapse to the first
// element and stamp objectType so strict LRSes accept it.
function normalizeActor(a: unknown): XapiActor | null {
  if (!a || typeof a !== 'object') return null;
  const actor: Record<string, unknown> = { ...(a as Record<string, unknown>) };
  (['mbox', 'name', 'openid', 'account'] as const).forEach((k) => {
    if (Array.isArray(actor[k])) actor[k] = (actor[k] as unknown[])[0];
  });
  if (!actor.objectType) actor.objectType = 'Agent';
  return actor as XapiActor;
}

function readLaunch(): Launch {
  const q = new URLSearchParams(window.location.search);
  let endpoint = q.get('endpoint') || '';
  if (endpoint && !endpoint.endsWith('/')) endpoint += '/';
  let actor: XapiActor | null = null;
  const raw = q.get('actor');
  if (raw) {
    try {
      actor = normalizeActor(JSON.parse(raw));
    } catch {
      actor = null;
    }
  }
  // Docebo passes `activity_id`; accept the `activityId` spelling too in
  // case a different LMS/config uses it, so completion still targets the
  // launched activity rather than silently falling back to the namespace.
  const launchActivityId = q.get('activity_id') || q.get('activityId') || '';
  return {
    endpoint,
    auth: q.get('auth') || '',
    registration: q.get('registration') || '',
    activityId: launchActivityId || `${NS}`,
    activityIdProvided: !!launchActivityId,
    actor,
  };
}

const LAUNCH = readLaunch();

/** True when launched by an LMS with a usable LRS endpoint + auth. */
export function isXapiLaunch(): boolean {
  return !!(LAUNCH.endpoint && LAUNCH.auth);
}

/** The launch registration (one attempt), or null outside a launch. */
export function launchRegistration(): string | null {
  return LAUNCH.registration || null;
}

/** Learner display name from the launch actor, or null. */
export function launchActorName(): string | null {
  return (LAUNCH.actor && LAUNCH.actor.name) || null;
}

function uuid(): string {
  try {
    if (window.crypto && 'randomUUID' in window.crypto) {
      return window.crypto.randomUUID();
    }
  } catch {
    /* fall through */
  }
  const b = new Uint8Array(16);
  (window.crypto || ({} as Crypto)).getRandomValues?.(b);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0'));
  return `${h[0]}${h[1]}${h[2]}${h[3]}-${h[4]}${h[5]}-${h[6]}${h[7]}-${h[8]}${h[9]}-${h[10]}${h[11]}${h[12]}${h[13]}${h[14]}${h[15]}`;
}

function headers(): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    Authorization: LAUNCH.auth,
    'X-Experience-API-Version': XAPI_VERSION,
  };
}

// ───────── Statement builders (the Rate Right taxonomy) ─────────

export type Level = 'L0' | 'L1' | 'L2' | 'L3';

type Score = { raw: number; min: number; max: number; scaled?: number };

type ContextExtras = {
  level?: Level;
  round?: number;
  'item-code'?: string;
  'objection-type'?: string;
  'capability-code'?: string;
  'normalized-score'?: number;
  'rounds-completed'?: number;
  'total-stars'?: number;
  'step-id'?: string;
  'step-number'?: number;
  'partner-id'?: string;
  'option-id'?: string;
  compliance?: string;
  'style-match'?: number;
  optimal?: boolean;
  mode?: string;
};

function verb(id: string, word: string) {
  return { id, display: { 'en-US': word } };
}

function interaction(idPath: string, name: string) {
  return {
    id: `${NS}${idPath}`,
    objectType: 'Activity',
    definition: { type: CMII, name: { 'en-US': name } },
  };
}

function extensions(extras: ContextExtras) {
  const e: Record<string, unknown> = {};
  (Object.keys(extras) as (keyof ContextExtras)[]).forEach((k) => {
    if (extras[k] !== undefined) e[`${EXT}/${k}`] = extras[k];
  });
  return e;
}

function context(extras: ContextExtras) {
  const c: Record<string, unknown> = { platform: 'Rate Right', language: 'en-US' };
  if (LAUNCH.registration) c.registration = LAUNCH.registration;
  const ext = extensions(extras);
  if (Object.keys(ext).length) c.extensions = ext;
  return c;
}

type Statement = Record<string, unknown>;

function statement(
  v: { id: string; word: string },
  object: unknown,
  extras: ContextExtras,
  result?: unknown,
): Statement {
  const s: Statement = {
    id: uuid(),
    timestamp: new Date().toISOString(),
    actor: LAUNCH.actor,
    verb: verb(v.word === 'initialized' ? `${ADL}/initialized` : `${ADL}/${v.word}`, v.word),
    object,
  };
  if (result) s.result = result;
  s.context = context(extras);
  return s;
}

// ───────── Emission (fire-and-forget, posted individually) ─────────

const STORAGE_BUFFER = 'rateRight:xapi:buffer';

// Durable outbox. Every statement is buffered BEFORE it is sent and only
// removed once the LRS confirms it stored (2xx, or 409 = already stored).
// Anything still buffered when the tab closes - a transient LRS failure, a
// page torn down mid-POST (notably the end-of-run `completed` statement) -
// is re-sent on the next launch (flushBuffer in xapiInitialized). Statement
// ids are stable, so the LRS dedupes a replay and the duplicate is
// harmless. This is what makes completion/score survive a blip instead of
// being lost for good. Capped so it can never grow unbounded.
function readBuffer(): Statement[] {
  try {
    const raw = localStorage.getItem(STORAGE_BUFFER);
    return raw ? (JSON.parse(raw) as Statement[]) : [];
  } catch {
    return [];
  }
}

function writeBuffer(arr: Statement[]): void {
  try {
    while (arr.length > 500) arr.shift();
    localStorage.setItem(STORAGE_BUFFER, JSON.stringify(arr));
  } catch {
    /* storage full / unavailable - ignore */
  }
}

/** Record a statement in the outbox (deduped by its stable id). */
function buffer(s: Statement): void {
  const arr = readBuffer();
  if (!arr.some((x) => x.id === s.id)) arr.push(s);
  writeBuffer(arr);
}

/** Drop a statement from the outbox once the LRS has confirmed it. */
function unbuffer(id: unknown): void {
  writeBuffer(readBuffer().filter((x) => x.id !== id));
}

/** POST one statement; remove it from the outbox only on confirmation. */
function send(s: Statement): void {
  if (!isXapiLaunch()) return;
  // One statement per request - a rejected statement can never drop
  // others, and the LMS marks completion from the launched-activity one.
  try {
    void fetch(`${LAUNCH.endpoint}statements`, {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify([s]),
      keepalive: true,
    })
      .then((res) => {
        // 2xx = stored; 409 = conflict/duplicate id = already stored.
        // Either way it's safely in the LRS, so stop retrying it.
        if (res && (res.ok || res.status === 409)) unbuffer(s.id);
        /* other statuses (incl. transient 5xx / auth) stay buffered */
      })
      .catch(() => {
        /* network failure - stays buffered for replay */
      });
  } catch {
    /* stays buffered for replay */
  }
}

function post(s: Statement): void {
  buffer(s);
  send(s);
}

/** Re-send any statements a prior session buffered but never confirmed. */
function flushBuffer(): void {
  if (!isXapiLaunch()) return;
  for (const s of readBuffer()) send(s);
}

/** Raw emit for a scored interaction (stars 0-3 + normalized 0-100). */
function emitInteraction(
  word: 'answered' | 'completed' | 'passed' | 'failed',
  idPath: string,
  name: string,
  extras: ContextExtras,
  opts: { response?: string; stars?: number; success?: boolean } = {},
) {
  const result: Record<string, unknown> = {};
  if (opts.response !== undefined) result.response = opts.response;
  if (opts.success !== undefined) result.success = opts.success;
  if (opts.stars !== undefined) {
    result.score = { raw: opts.stars, min: 0, max: 3, scaled: opts.stars / 3 } as Score;
  }
  post(statement({ id: word, word }, interaction(idPath, name), extras, result));
}

// ───────── Public event API (call these from the app) ─────────

/** Session start. */
export function xapiInitialized() {
  // Re-send anything a previous session couldn't confirm (e.g. a completion
  // statement lost when the tab closed before its POST landed).
  flushBuffer();
  post(
    statement(
      { id: 'initialized', word: 'initialized' },
      { id: LAUNCH.activityId, objectType: 'Activity', definition: { type: COURSE, name: { 'en-US': 'Rate Right' } } },
      { level: 'L0' },
    ),
  );
}

/** A clearance knowledge-check answer. */
export function xapiClearanceItem(itemId: string, correct: boolean, response?: string) {
  if (!EMIT_GRANULAR) return;
  emitInteraction('answered', `/clearance/${itemId}`, `Clearance - ${itemId}`, {
    level: 'L0',
    'item-code': itemId,
  }, { success: correct, response });
}

/** Clearance cleared (headline gate; pct is 0-100). */
export function xapiClearancePassed(pct: number) {
  post(
    statement({ id: 'passed', word: 'passed' }, interaction('/clearance', 'Clearance'), {
      level: 'L0',
      'item-code': 'L0.3',
      'normalized-score': Math.round(pct),
    }, { success: true, completion: true, score: { raw: Math.round(pct), min: 0, max: 100, scaled: pct / 100 } }),
  );
}

/** A round started. */
export function xapiRoundStarted(round: number, level: Level) {
  if (!EMIT_GRANULAR) return;
  post(
    statement(
      { id: 'attempted', word: 'attempted' },
      interaction(`/round-${round}`, `Round ${round}`),
      { level, round },
    ),
  );
}

/** A scored in-round decision (stars 0-3). */
export function xapiDecision(args: {
  round: number;
  level: Level;
  partnerId: string;
  stepId: string;
  stepNumber: number;
  optionId: string;
  compliance: string;
  styleMatch: number;
  optimal: boolean;
  itemCode?: string;
  capabilityCode?: string;
  objectionCode?: string;
}) {
  if (!EMIT_GRANULAR) return;
  // Each decision is a UNIQUE object per step (/round-{n}/step-{m}) with a
  // readable name, mirroring the clearance items - so each shows as its own
  // "Round N - Step M" line in Docebo AND the LRS keys them separately. The
  // per-decision detail (step id/number, option, compliance, style, optimal,
  // and the optional capability/objection codes) rides in the extensions +
  // result, which is what the reporting pipeline reads.
  emitInteraction(
    'answered',
    `/round-${args.round}/step-${args.stepNumber}`,
    `Round ${args.round} - Step ${args.stepNumber}`,
    {
      level: args.level,
      round: args.round,
      'step-id': args.stepId,
      'step-number': args.stepNumber,
      'partner-id': args.partnerId,
      'option-id': args.optionId,
      compliance: args.compliance,
      'style-match': args.styleMatch,
      optimal: args.optimal,
      'item-code': args.itemCode,
      'capability-code': args.capabilityCode,
      'objection-type': args.objectionCode,
    },
    { response: args.optionId, success: args.optimal },
  );
}

/** A round completed with its star score. */
export function xapiRoundCompleted(round: number, level: Level, stars: number) {
  emitInteraction('completed', `/round-${round}`, `Round ${round}`, {
    level,
    round,
    'normalized-score': Math.round((stars / 3) * 100),
  }, { stars, success: stars > 0 });
}

/** A level milestone celebration (clearance / Level 1 / Level 2). */
export function xapiLevelMilestone(
  level: Level,
  opts: { roundsCompleted?: number; totalStars?: number } = {},
) {
  post(
    statement({ id: 'completed', word: 'completed' }, interaction(`/milestone/${level}`, `${level} complete`), {
      level,
      'rounds-completed': opts.roundsCompleted,
      'total-stars': opts.totalStars,
    }, { completion: true, success: true }),
  );
}

/**
 * Final completion - posted against the LMS-launched activity id (not a
 * custom Rate Right id), which is the only object the LMS flips the
 * lesson to Completed on. Idempotent to call more than once. `score` is
 * 0-100. No-ops gracefully outside a launch.
 */
export function xapiCompleted(score: number) {
  const pct = Math.max(0, Math.min(100, Math.round(score)));
  if (isXapiLaunch() && !LAUNCH.activityIdProvided) {
    // No activity id on the launch URL: completion is going to the
    // namespace fallback, which the LMS cannot flip the lesson on. Make it
    // visible rather than silently failing to record completion.
    try {
      console.warn(
        '[xAPI] No activity_id on launch URL - completion is targeting the fallback id; the LMS may not record course completion.',
      );
    } catch {
      /* ignore */
    }
  }
  post({
    id: uuid(),
    timestamp: new Date().toISOString(),
    actor: LAUNCH.actor,
    verb: verb(`${ADL}/completed`, 'completed'),
    object: {
      id: LAUNCH.activityId,
      objectType: 'Activity',
      definition: { type: COURSE, name: { 'en-US': 'Rate Right' } },
    },
    result: { completion: true, success: true, score: { raw: pct, min: 0, max: 100, scaled: pct / 100 } },
    context: context({}),
  });
}

// ───────── State API persistence (resume slice) ─────────

function stateUrl(stateId: string): string | null {
  if (!isXapiLaunch() || !LAUNCH.actor) return null;
  // Scope the resume document to activity + agent ONLY - deliberately NOT
  // by registration. Docebo mints a new `registration` on each launch, so
  // a registration-scoped State document would be a different (empty) doc
  // every return, wiping all progress. Scoping to activity+agent makes the
  // resume document stable across launches/attempts for the same learner,
  // which is what lets them come back and continue. (An explicit in-app
  // reset deletes it via deleteState - see clearPersistedState.)
  const params = new URLSearchParams({
    activityId: LAUNCH.activityId,
    agent: JSON.stringify(LAUNCH.actor),
    stateId,
  });
  return `${LAUNCH.endpoint}activities/state?${params.toString()}`;
}

/** GET the resume document, or null if absent / not launched. */
export async function getState<T>(stateId: string): Promise<T | null> {
  const url = stateUrl(stateId);
  if (!url) return null;
  try {
    const res = await fetch(url, { method: 'GET', headers: headers() });
    if (res.status === 404) return null;
    if (!res.ok) return null;
    const text = await res.text();
    return text ? (JSON.parse(text) as T) : null;
  } catch {
    return null;
  }
}

/**
 * PUT the resume document. SERIALIZED: each write waits for the previous to
 * settle, so a slower earlier PUT can't land after a later one and regress
 * the resume document (progress appearing to go backwards on relaunch - e.g.
 * a learner who finished 20 rounds relaunching to a lower count). Keeps
 * keepalive so an in-flight write still completes during an unload.
 */
let statePutChain: Promise<void> = Promise.resolve();
export function putState(stateId: string, data: unknown): void {
  const url = stateUrl(stateId);
  if (!url) return;
  const body = JSON.stringify(data);
  statePutChain = statePutChain.then(async () => {
    try {
      await fetch(url, { method: 'PUT', headers: headers(), body, keepalive: true });
    } catch {
      /* ignore - the next PUT, or the next-launch max-merge, heals it */
    }
  });
}

/**
 * DELETE the resume document. Needed because the State doc is now scoped
 * to activity + agent (not registration), so it no longer self-clears on a
 * new launch - an explicit reset must remove it. No-ops outside a launch.
 */
export function deleteState(stateId: string): void {
  const url = stateUrl(stateId);
  if (!url) return;
  try {
    void fetch(url, { method: 'DELETE', headers: headers() }).catch(() => {
      /* fire-and-forget */
    });
  } catch {
    /* ignore */
  }
}
