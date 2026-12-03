import { useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  ChevronRight,
  ChevronDown,
  ChevronUp,
  Check,
  RotateCcw,
  Award,
  AlertCircle,
} from 'lucide-react';
import type { GameState, KnowledgeCheckResult, ParityRegime } from '../types';
import { gmScript } from '../data/gameMasterScript';
import { getEmailAudit } from '../data/emailAudit';
import { dataInsightsChallenges } from '../data/dashboardHotspot';
import { getMiniScenarios, getMiniScenarioTotalItems } from '../data/miniScenarios';

interface ClearanceSummaryScreenProps {
  results: KnowledgeCheckResult[];
  /**
   * Learner's parity regime, used to resolve the regime-specific
   * Email Audit phrase content when surfacing missed items.
   */
  regime: ParityRegime | null;
  /**
   * Called when the learner clicks Continue. `cleared` reflects whether
   * they actually passed the threshold (vs continuing anyway).
   * `scorePct` is the overall correct fraction (0-1) at the moment of
   * continue - used by the SCORM adapter to populate cmi.core.score.raw.
   */
  onContinue: (cleared: boolean, scorePct: number) => void;
  onRetry: (
    activityScreen: GameState['screen'],
    itemMatcher: (itemId: string) => boolean,
  ) => void;
}

const PASS_THRESHOLD = 0.8;

// Day-one-with-Alex scored item ids, derived from the script so the
// matcher and the expected total can never drift. Previously the matcher
// was `/^[AB]\d$/` (single digit - silently dropped A10-A12) and totalItems
// was hard-coded to 5 while there are 14 questions. That made pct =
// correct/5 exceed 1.0, so the activity showed "PASSING" even with items
// missed and the overall % never lined up with the cards - the exact
// "all green but not cleared" state reviewers hit.
const GM_ITEM_IDS: string[] = gmScript
  .filter((b) => b.type === 'question')
  .map((b) => (b.type === 'question' ? b.question.itemId : ''))
  .filter((id) => /^[AB]\d+$/.test(id));

interface ActivityDef {
  id: 'gm-chat' | 'data-insights' | 'email-audit' | 'mini-scenarios' | 'issue-tree';
  label: string;
  description: string;
  screen: GameState['screen'];
  /** Whether items match (used for filtering results and clearing on retry). */
  itemMatcher: (itemId: string) => boolean;
  /** Total expected items for this activity (for "X / Y" display). */
  totalItems: number;
  /** True if this activity has no scoring - completion only. */
  completionOnly?: boolean;
}

const activities: ActivityDef[] = [
  {
    id: 'gm-chat',
    label: 'Day one with Alex',
    description: 'Pricing basics: eRPD and on-platform vs cross-channel',
    screen: 'l0-gm-chat',
    itemMatcher: (id) => /^[AB]\d+$/.test(id),
    totalItems: GM_ITEM_IDS.length,
  },
  {
    id: 'data-insights',
    label: 'Data & Insights',
    description: 'Reading partner KPI snapshots and spotting where attention is needed',
    screen: 'l0-dashboard-hotspot',
    itemMatcher: (id) => id.startsWith('data-insights-'),
    totalItems: dataInsightsChallenges.length,
  },
  {
    id: 'email-audit',
    label: 'Call Audit',
    description: 'Safe vs unsafe pricing phrases in a colleague\'s call transcript',
    screen: 'l0-email-audit',
    itemMatcher: (id) => id.startsWith('email-audit-'),
    totalItems: 5,
  },
  {
    id: 'mini-scenarios',
    label: 'Warm Up',
    description: 'A case file walked step by step: signal, diagnose, narrative, next step',
    screen: 'l0-mini-scenarios',
    itemMatcher: (id) => id.startsWith('mini-scenario-'),
    // Placeholder; the real per-regime total is resolved in the map below
    // (the Warm Up is now a single regime-specific case file).
    totalItems: 4,
  },
  {
    id: 'issue-tree',
    label: 'How we diagnose',
    description: 'Walked the seven phases of a pricing diagnosis',
    screen: 'l0-issue-tree-reveal',
    itemMatcher: () => false,
    totalItems: 0,
    completionOnly: true,
  },
];

interface ActivityScore {
  activity: ActivityDef;
  attempted: number;
  correct: number;
  missedResults: KnowledgeCheckResult[];
  pct: number;
  passing: boolean;
}

/**
 * Score an activity from its knowledge-check results. Dedupes by
 * itemId (keeping the latest result per item) so the percentage is
 * never inflated by stale or duplicate entries - a learner who
 * retried via DevNav or any future path that re-records results
 * won't end up over 100% on a card.
 */
function scoreActivity(
  activity: ActivityDef,
  results: KnowledgeCheckResult[],
): ActivityScore {
  if (activity.completionOnly) {
    return {
      activity,
      attempted: 1,
      correct: 1,
      missedResults: [],
      pct: 1,
      passing: true,
    };
  }
  const own = results.filter((r) => activity.itemMatcher(r.itemId));
  const latestById = new Map<string, KnowledgeCheckResult>();
  for (const r of own) {
    latestById.set(r.itemId, r);
  }
  const deduped = Array.from(latestById.values());
  const correct = deduped.filter((r) => r.correct).length;
  const missed = deduped.filter((r) => !r.correct);
  const total = activity.totalItems;
  const pct = total === 0 ? 0 : correct / total;
  return {
    activity,
    attempted: deduped.length,
    correct,
    missedResults: missed,
    pct,
    passing: pct >= PASS_THRESHOLD,
  };
}

interface MissedItemDetail {
  itemId: string;
  prompt: string;
  correctText: string;
  rationale: string;
  source?: string;
}

function getMissedItemDetail(
  itemId: string,
  regime: ParityRegime | null,
): MissedItemDetail | null {
  // GM Chat questions
  for (const beat of gmScript) {
    if (beat.type === 'question' && beat.question.itemId === itemId) {
      const correct = beat.question.options.find((o) => o.isCorrect);
      return {
        itemId,
        prompt: beat.question.prompt,
        correctText: correct?.text ?? '',
        rationale: beat.question.followUp.incorrect,
      };
    }
  }
  // Email Audit phrases - look up in the regime-specific scenario so
  // the rendered prompt/rationale matches what the learner saw.
  if (itemId.startsWith('email-audit-')) {
    const phraseId = itemId.replace('email-audit-', '');
    const phrase = getEmailAudit(regime).phrases.find((p) => p.id === phraseId);
    if (phrase) {
      return {
        itemId,
        prompt: `"${phrase.text}"`,
        correctText: phrase.isSafe ? 'Safe to say' : 'Unsafe - shouldn\'t have said it',
        rationale: phrase.rationale.incorrect,
        source: phrase.source,
      };
    }
  }
  // Mini-scenario steps. itemId shape: mini-scenario-{scenarioId}-{stepId}.
  // We only surface the prompt (per the "don't reveal the answer" rule) but
  // prefix it with the case-file name + step label so the learner can
  // orient themselves before hitting Retry.
  if (itemId.startsWith('mini-scenario-')) {
    for (const scenario of getMiniScenarios(regime)) {
      for (const step of scenario.steps) {
        if (itemId === `mini-scenario-${scenario.id}-${step.id}`) {
          return {
            itemId,
            prompt: `${scenario.propertyName} · Step ${scenario.steps.indexOf(step) + 1} (${step.label}): ${step.prompt}`,
            correctText: '',
            rationale: '',
          };
        }
      }
    }
  }
  // Data & Insights challenges
  if (itemId.startsWith('data-insights-')) {
    const challengeId = itemId.replace('data-insights-', '');
    const challenge = dataInsightsChallenges.find((c) => c.id === challengeId);
    if (challenge) {
      const correctOption = challenge.options.find(
        (o) => o.hotelId === challenge.correctHotelId,
      );
      return {
        itemId,
        prompt: challenge.prompt,
        correctText: correctOption?.label ?? '',
        rationale: challenge.feedback.incorrect,
      };
    }
  }
  return null;
}

export function ClearanceSummaryScreen({
  results,
  regime,
  onContinue,
  onRetry,
}: ClearanceSummaryScreenProps) {
  const [expandedActivity, setExpandedActivity] = useState<string | null>(null);

  // Call Audit is the one activity whose item count varies by regime, so
  // its total is resolved from the regime-specific phrase set here rather
  // than a hard-coded literal (which could drift if an SME adds/removes a
  // phrase in one regime - the same >100%/false-passing failure mode as
  // the old gm-chat bug).
  const activityScores = activities.map((a) =>
    scoreActivity(
      a.id === 'email-audit'
        ? { ...a, totalItems: getEmailAudit(regime).phrases.length }
        : a.id === 'mini-scenarios'
          ? { ...a, totalItems: getMiniScenarioTotalItems(regime) }
          : a,
      results,
    ),
  );
  const scorable = activityScores.filter((a) => !a.activity.completionOnly);
  const totalAttempted = scorable.reduce((sum, a) => sum + a.attempted, 0);
  const totalCorrect = scorable.reduce((sum, a) => sum + a.correct, 0);
  const overallPct = totalAttempted === 0 ? 0 : totalCorrect / totalAttempted;
  const scoreMet = overallPct >= PASS_THRESHOLD;
  const allAttempted = scorable.every((a) => a.attempted >= a.activity.totalItems);
  const cleared = scoreMet && allAttempted;
  // When the score already clears 80% but an activity isn't fully done, the
  // blocker is completeness, not the percentage. The messaging below must
  // say that rather than the false "below the 80% threshold" (which read as
  // a bug to a learner sitting on 86%).
  const incompleteOnly = scoreMet && !allAttempted;
  // The activity the learner should fix next: the first not passing / not
  // fully attempted, else (defensive - so the button is NEVER a dead
  // "Locked" while not cleared) the one with the most missed items, else
  // the first scorable activity. scorable is always non-empty here.
  const firstRetryable = !cleared
    ? scorable.find((a) => !a.passing || a.attempted < a.activity.totalItems) ??
      [...scorable].sort(
        (a, b) => b.missedResults.length - a.missedResults.length,
      )[0]
    : undefined;

  return (
    <div
      style={{
        minHeight: '100%',
        display: 'flex',
        flexDirection: 'column',
        background: 'var(--brand-navy-dark)',
        color: 'var(--white)',
        overflow: 'hidden auto',
      }}
    >
      {/* Top label */}
      <div style={{ padding: '20px 28px 6px', flexShrink: 0 }}>
        <div
          style={{
            fontSize: 11,
            fontWeight: 700,
            color: 'var(--brand-yellow)',
            textTransform: 'uppercase',
            letterSpacing: '0.18em',
          }}
        >
          Clearance summary
        </div>
      </div>

      {/* Scrollable content */}
      <div style={{ flex: 1, overflowY: 'auto', padding: '8px 28px 24px' }}>
        <div style={{ maxWidth: 760, margin: '0 auto' }}>
          {/* Status banner */}
          <StatusBanner
            cleared={cleared}
            scoreMet={scoreMet}
            overallPct={overallPct}
            totalCorrect={totalCorrect}
            totalAttempted={totalAttempted}
          />

          {/* Activity cards */}
          <div style={{ marginTop: 24, display: 'flex', flexDirection: 'column', gap: 12 }}>
            {activityScores.map((score) => (
              <ActivityCard
                key={score.activity.id}
                score={score}
                regime={regime}
                expanded={expandedActivity === score.activity.id}
                onToggleExpand={() =>
                  setExpandedActivity((cur) =>
                    cur === score.activity.id ? null : score.activity.id,
                  )
                }
                onRetry={() => onRetry(score.activity.screen, score.activity.itemMatcher)}
              />
            ))}
          </div>
        </div>
      </div>

      {/* Continue bar */}
      <div
        style={{
          flexShrink: 0,
          // Extra left padding so the helper text clears the fixed Feedback
          // button pinned bottom-left (left:18, ~115px wide - fixed size, so
          // this clearance holds on every viewport width, not just one).
          // flexWrap lets the CTA drop below the text on narrow viewports
          // instead of colliding/clipping.
          padding: '18px 28px 22px 150px',
          borderTop: '1px solid rgba(255,255,255,0.08)',
          background: 'rgba(0,0,0,0.22)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 14,
        }}
      >
        <div style={{ fontSize: 12, color: 'rgba(255,255,255,0.6)', maxWidth: 480 }}>
          {cleared
            ? "You're cleared. Time to put it into practice with real partners."
            : incompleteOnly
              ? firstRetryable
                ? `You're above the 80% mark, but every activity has to be completed to clear. Finish ${firstRetryable.activity.label} - or use the buttons on any activity flagged above.`
                : "You're above the 80% mark, but every activity has to be completed to clear."
              : firstRetryable
                ? `You need 80% or higher to clear. Retry ${firstRetryable.activity.label} to raise your score - or use the Retry buttons on any activity above.`
                : 'You need 80% or higher to clear.'}
        </div>
        <button
          onClick={() => {
            if (cleared) {
              onContinue(cleared, overallPct);
            } else if (firstRetryable) {
              onRetry(
                firstRetryable.activity.screen,
                firstRetryable.activity.itemMatcher,
              );
            }
          }}
          disabled={!cleared && !firstRetryable}
          style={{
            background:
              cleared || firstRetryable ? 'var(--brand-yellow)' : 'rgba(255,255,255,0.06)',
            color:
              cleared || firstRetryable ? 'var(--brand-navy)' : 'rgba(255,255,255,0.4)',
            padding: '12px 26px',
            borderRadius: 'var(--radius-sm)',
            fontSize: 15,
            fontWeight: 700,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            border: cleared || firstRetryable ? 'none' : '1.5px solid rgba(255,255,255,0.10)',
            cursor: cleared || firstRetryable ? 'pointer' : 'not-allowed',
            boxShadow:
              cleared || firstRetryable ? '0 6px 18px rgba(254, 186, 2, 0.25)' : 'none',
            transition: 'background 0.15s ease',
            flexShrink: 0,
          }}
          onMouseEnter={(e) => {
            if (cleared || firstRetryable)
              e.currentTarget.style.background = 'var(--brand-yellow-light)';
          }}
          onMouseLeave={(e) => {
            if (cleared || firstRetryable)
              e.currentTarget.style.background = 'var(--brand-yellow)';
          }}
        >
          {cleared
            ? 'Continue to the partner sim'
            : firstRetryable
              ? `${incompleteOnly && firstRetryable.attempted < firstRetryable.activity.totalItems ? 'Finish' : 'Retry'} ${firstRetryable.activity.label} to clear`
              : 'Locked'}
          <ChevronRight size={17} />
        </button>
      </div>
    </div>
  );
}

// ───────────────────────── Sub-components ─────────────────────────

function StatusBanner({
  cleared,
  scoreMet,
  overallPct,
  totalCorrect,
  totalAttempted,
}: {
  cleared: boolean;
  scoreMet: boolean;
  overallPct: number;
  totalCorrect: number;
  totalAttempted: number;
}) {
  const accent = cleared ? 'var(--success)' : 'var(--warning)';
  const accentBg = cleared ? 'rgba(0, 138, 14, 0.12)' : 'rgba(232, 150, 12, 0.12)';
  const Icon = cleared ? Award : AlertCircle;

  return (
    <motion.div
      initial={{ y: 12 }}
      animate={{ y: 0 }}
      transition={{ duration: 0.3, ease: 'easeOut' }}
      style={{
        padding: '24px 26px',
        background: accentBg,
        border: `1.5px solid ${accent}`,
        borderRadius: 14,
        display: 'flex',
        alignItems: 'center',
        gap: 18,
      }}
    >
      <div
        style={{
          width: 56,
          height: 56,
          borderRadius: '50%',
          background: accent,
          color: 'var(--white)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          flexShrink: 0,
        }}
      >
        <Icon size={28} strokeWidth={2.2} />
      </div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div
          style={{
            fontSize: 22,
            fontWeight: 800,
            color: 'var(--white)',
            letterSpacing: '-0.01em',
            marginBottom: 4,
          }}
        >
          {cleared ? "You're cleared" : 'Not yet cleared'}
        </div>
        <div style={{ fontSize: 13.5, color: 'rgba(255,255,255,0.78)', lineHeight: 1.5 }}>
          {totalAttempted > 0
            ? `${totalCorrect} of ${totalAttempted} questions correct overall (${Math.round(overallPct * 100)}%). ${
                cleared
                  ? 'Above the 80% threshold.'
                  : scoreMet
                    ? 'Above the 80% threshold - you just need to complete every activity to clear (see the ones flagged below).'
                    : 'Below the 80% threshold - revisit the activities flagged below if you want.'
              }`
            : "You haven't attempted any of the activities yet."}
        </div>
      </div>
    </motion.div>
  );
}

function ActivityCard({
  score,
  regime,
  expanded,
  onToggleExpand,
  onRetry,
}: {
  score: ActivityScore;
  regime: ParityRegime | null;
  expanded: boolean;
  onToggleExpand: () => void;
  onRetry: () => void;
}) {
  const { activity, attempted, correct, missedResults, pct, passing } = score;

  let statusColor = 'var(--grey-400)';
  let statusLabel = 'Not started';
  if (activity.completionOnly && attempted > 0) {
    statusColor = 'var(--brand-blue)';
    statusLabel = 'Walked through';
  } else if (attempted === 0) {
    statusColor = 'rgba(255,255,255,0.4)';
    statusLabel = 'Not started';
  } else if (passing) {
    statusColor = 'var(--success)';
    statusLabel = `${correct} / ${activity.totalItems} - passing`;
  } else {
    statusColor = 'var(--warning)';
    statusLabel = `${correct} / ${activity.totalItems} - revisit`;
  }

  const canRetry = !activity.completionOnly && (!passing || attempted < activity.totalItems);
  const hasMisses = missedResults.length > 0;

  return (
    <div
      style={{
        background: 'rgba(255,255,255,0.04)',
        border: '1.5px solid rgba(255,255,255,0.08)',
        borderRadius: 12,
        overflow: 'hidden',
      }}
    >
      <div
        style={{
          padding: '16px 18px',
          display: 'flex',
          alignItems: 'center',
          gap: 14,
        }}
      >
        {/* Status dot + percentage ring */}
        <div
          style={{
            width: 44,
            height: 44,
            borderRadius: '50%',
            background: 'rgba(255,255,255,0.04)',
            border: `2px solid ${statusColor}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: statusColor,
            flexShrink: 0,
          }}
        >
          {activity.completionOnly && attempted > 0 ? (
            <Check size={20} strokeWidth={3} />
          ) : passing && attempted > 0 ? (
            <Check size={20} strokeWidth={3} />
          ) : attempted === 0 ? (
            <span style={{ fontSize: 14, fontWeight: 700 }}>-</span>
          ) : (
            <span style={{ fontSize: 13, fontWeight: 800 }}>{Math.round(pct * 100)}%</span>
          )}
        </div>

        {/* Title + status */}
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--white)', marginBottom: 2 }}>
            {activity.label}
          </div>
          <div style={{ fontSize: 12.5, color: 'rgba(255,255,255,0.6)' }}>
            {activity.description}
          </div>
        </div>

        <div
          style={{
            fontSize: 12,
            fontWeight: 700,
            color: statusColor,
            padding: '5px 11px',
            background: 'rgba(255,255,255,0.04)',
            borderRadius: 100,
            textTransform: 'uppercase',
            letterSpacing: '0.04em',
            flexShrink: 0,
          }}
        >
          {statusLabel}
        </div>

        {hasMisses && (
          <button
            onClick={onToggleExpand}
            style={{
              background: 'transparent',
              color: 'rgba(255,255,255,0.7)',
              border: '1px solid rgba(255,255,255,0.12)',
              borderRadius: 8,
              padding: '6px 9px',
              fontSize: 12,
              fontWeight: 600,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: 4,
              flexShrink: 0,
            }}
            aria-label="Show missed items"
          >
            {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
            {missedResults.length} missed
          </button>
        )}

        {canRetry && (
          <button
            onClick={onRetry}
            style={{
              background: 'rgba(254, 186, 2, 0.14)',
              color: 'var(--brand-yellow)',
              border: '1px solid rgba(254, 186, 2, 0.45)',
              borderRadius: 8,
              padding: '6px 12px',
              fontSize: 12,
              fontWeight: 700,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              flexShrink: 0,
              transition: 'background 0.15s ease',
            }}
            onMouseEnter={(e) => {
              e.currentTarget.style.background = 'rgba(254, 186, 2, 0.22)';
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.background = 'rgba(254, 186, 2, 0.14)';
            }}
          >
            <RotateCcw size={12} />
            Retry
          </button>
        )}
      </div>

      <AnimatePresence initial={false}>
        {expanded && hasMisses && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.25, ease: 'easeOut' }}
            style={{
              borderTop: '1px solid rgba(255,255,255,0.06)',
              overflow: 'hidden',
            }}
          >
            <div style={{ padding: '12px 18px 18px' }}>
              {missedResults.map((r, i) => {
                const detail = getMissedItemDetail(r.itemId, regime);
                if (!detail) return null;
                return (
                  <div
                    key={r.itemId}
                    style={{
                      padding: '12px 14px',
                      background: 'rgba(232, 150, 12, 0.06)',
                      border: '1px solid rgba(232, 150, 12, 0.2)',
                      borderRadius: 8,
                      marginBottom: i < missedResults.length - 1 ? 8 : 0,
                    }}
                  >
                    <div
                      style={{
                        fontSize: 13,
                        fontWeight: 600,
                        color: 'var(--white)',
                        marginBottom: 6,
                        lineHeight: 1.45,
                      }}
                    >
                      {detail.prompt}
                    </div>
                    <div
                      style={{
                        fontSize: 11.5,
                        color: 'rgba(255,255,255,0.55)',
                        fontStyle: 'italic',
                        lineHeight: 1.45,
                      }}
                    >
                      {canRetry
                        ? 'You marked this incorrectly. Use the Retry button below to redo the questions you missed.'
                        : 'You marked this incorrectly, though you passed this activity overall.'}
                    </div>
                  </div>
                );
              })}
              {canRetry && (
                <button
                  onClick={onRetry}
                  style={{
                    marginTop: 12,
                    width: '100%',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 8,
                    padding: '11px 14px',
                    background: 'var(--brand-yellow)',
                    color: 'var(--brand-navy)',
                    border: 'none',
                    borderRadius: 8,
                    fontSize: 13.5,
                    fontWeight: 800,
                    cursor: 'pointer',
                    boxShadow: '0 4px 12px rgba(254, 186, 2, 0.25)',
                  }}
                >
                  <RotateCcw size={14} />
                  Retry {activity.label}
                </button>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
