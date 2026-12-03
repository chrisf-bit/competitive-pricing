import { useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Check } from 'lucide-react';
import './index.css';
import { useGame } from './hooks/useGame';
import { TOTAL_ROUNDS, isAlreadyEngaged } from './engine/gameEngine';
import { Header } from './components/Header';
import { GuidePanel } from './components/GuidePanel';
import { TutorialOverlay } from './components/TutorialOverlay';
import { FeedbackButton } from './components/FeedbackButton';
import { DisclaimerModal } from './components/DisclaimerModal';
import { ClearanceShell } from './components/ClearanceShell';
import { ConversationMissing } from './components/ConversationMissing';
import { SplashScreen } from './screens/SplashScreen';
import { BriefingScreen } from './screens/BriefingScreen';
import { MarketSelectScreen } from './screens/MarketSelectScreen';
import { CharacterBuildScreen } from './screens/CharacterBuildScreen';
import { GameMasterChatScreen } from './screens/GameMasterChatScreen';
import { EmailAuditScreen } from './screens/EmailAuditScreen';
import { DashboardHotspotScreen } from './screens/DashboardHotspotScreen';
import { IssueTreeRevealScreen } from './screens/IssueTreeRevealScreen';
import { MiniScenariosScreen } from './screens/MiniScenariosScreen';
import { ClearanceSummaryScreen } from './screens/ClearanceSummaryScreen';
import { ClearedCelebrationScreen } from './screens/ClearedCelebrationScreen';
import { Level1CompleteScreen } from './screens/Level1CompleteScreen';
import { Level2CompleteScreen } from './screens/Level2CompleteScreen';
import { PortfolioScreen } from './screens/PortfolioScreen';
import { RoundSelectScreen } from './screens/RoundSelectScreen';
import { PartnerDetailScreen } from './screens/PartnerDetailScreen';
import { ConversationScreen } from './screens/ConversationScreen';
import { BranchingConversationScreen } from './screens/BranchingConversationScreen';
import { ConversationReportScreen } from './screens/ConversationReportScreen';
import { DebriefScreen } from './screens/DebriefScreen';
import {
  xapiClearancePassed,
  xapiLevelMilestone,
  xapiCompleted,
  xapiRoundCompleted,
  xapiRoundStarted,
} from './util/xapi';
import { getPortfolioForRound } from './data/portfolioByRound';

export default function App() {
  const game = useGame();
  const { state } = game;
  const [showTutorial, setShowTutorial] = useState(false);
  const [showSplash, setShowSplash] = useState(true);
  const [showSavedToast, setShowSavedToast] = useState(false);
  const prevL0ScreenRef = useRef<string | null>(null);

  // Auto-fire the Portfolio tutorial the first time the learner
  // actually lands on the Portfolio screen. Previously fired inline
  // from the clearance / celebration onContinue callbacks, but the
  // Round Select hub sits between clearance and Portfolio now, so
  // that path fired the tour on Round Select where its target
  // (guide-panel) isn't rendered. Watching state.screen defers the
  // fire until Portfolio actually mounts.
  useEffect(() => {
    if (
      state.screen === 'portfolio' &&
      !state.tutorialShown &&
      !showTutorial &&
      !showSplash
    ) {
      // Intentional fire-once-on-mount: the tour must open after the
      // Portfolio (and its guide-panel target) has rendered, so it can
      // only be triggered from an effect watching the screen. The one
      // extra render is harmless and happens once per playthrough.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setShowTutorial(true);
      game.markTutorialShown();
    }
  }, [state.screen, state.tutorialShown, showTutorial, showSplash, game]);

  // Auto-fire the Partner Detail tutorial the first time the learner
  // lands on that screen. Same pattern as above: gated on the
  // partner-detail-specific flag so the Portfolio tour doesn't
  // trigger this one and vice versa.
  useEffect(() => {
    if (
      state.screen === 'partner-detail' &&
      !state.partnerDetailTutorialShown &&
      !showTutorial &&
      !showSplash
    ) {
      // Intentional fire-once-on-mount, same rationale as the Portfolio
      // tour above - must open after Partner Detail has rendered.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setShowTutorial(true);
      game.markPartnerDetailTutorialShown();
    }
  }, [state.screen, state.partnerDetailTutorialShown, showTutorial, showSplash, game]);

  // Emit xAPI statements at key milestones. Declarative - watch the screen
  // and the graded round; refs guard against re-emitting on re-render or
  // revisit. Everything no-ops outside an LMS launch (the sender checks).
  const emittedRounds = useRef<Set<number>>(new Set());
  const startedRounds = useRef<Set<number>>(new Set());
  const emittedScreens = useRef<Set<string>>(new Set());
  useEffect(() => {
    const totalStars = Object.values(state.roundStars).reduce<number>(
      (a, s) => a + (s ?? 0),
      0,
    );
    const completionPct = Math.round((totalStars / (TOTAL_ROUNDS * 3)) * 100);

    // Round started: fire once per round when a conversation opens.
    if (
      state.conversationInProgress &&
      !startedRounds.current.has(state.currentRound)
    ) {
      startedRounds.current.add(state.currentRound);
      xapiRoundStarted(state.currentRound, state.currentRound > 10 ? 'L2' : 'L1');
    }

    if (state.screen === 'conversation-report') {
      const round = state.currentRound;
      if (!emittedRounds.current.has(round)) {
        emittedRounds.current.add(round);
        xapiRoundCompleted(round, round > 10 ? 'L2' : 'L1', state.roundStars[round] ?? 0);
      }
    }
    if (state.screen === 'level-1-complete' && !emittedScreens.current.has('m-l1')) {
      emittedScreens.current.add('m-l1');
      xapiLevelMilestone('L1', { roundsCompleted: 10, totalStars });
    }
    if (state.screen === 'level-2-complete' && !emittedScreens.current.has('m-l2')) {
      emittedScreens.current.add('m-l2');
      xapiLevelMilestone('L2', { roundsCompleted: 10, totalStars });
    }
    // Final completion fires on the Level 2 celebration (the real "finished
    // all 20 rounds" moment), with the Debrief as a harmless fallback so it
    // still lands via Play Again / legacy paths. Idempotent via one guard.
    if (
      (state.screen === 'level-2-complete' || state.screen === 'debrief') &&
      !emittedScreens.current.has('completed')
    ) {
      emittedScreens.current.add('completed');
      xapiCompleted(completionPct);
    }
  }, [state.screen, state.currentRound, state.roundStars, state.conversationInProgress]);

  // Flash a brief "Progress saved" confirmation whenever a clearance
  // activity completes (its knowledge-check results get recorded). Teaches
  // "completing an activity saves your progress" without a standing warning.
  useEffect(() => {
    const s = state.screen;
    const isL0 = s.startsWith('l0-');
    const prev = prevL0ScreenRef.current;
    prevL0ScreenRef.current = isL0 ? s : null;
    // Flash "Progress saved" when the learner ADVANCES from one clearance
    // screen to the next (an activity just completed + saved) - once per
    // advance. Keyed off the screen move, not the knowledge-check count,
    // because Day one now records each answer (which would otherwise flash
    // the toast on every question). Not on first entry, splash, or cleared.
    if (showSplash || !isL0 || !prev || prev === s || state.level0Progress.cleared) {
      return;
    }
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setShowSavedToast(true);
    const t = setTimeout(() => setShowSavedToast(false), 2500);
    return () => clearTimeout(t);
  }, [showSplash, state.screen, state.level0Progress.cleared]);

  if (showSplash) {
    // "Resume" instead of "Begin" when the learner is returning with saved
    // progress: cleared clearance, any round stars, or part-way through a
    // clearance activity (the resumed screen is an l0- screen).
    const hasSavedProgress =
      state.level0Progress.cleared ||
      Object.keys(state.roundStars).length > 0 ||
      state.level0Progress.knowledgeCheckResults.length > 0 ||
      state.screen.startsWith('l0-');
    return (
      <SplashScreen
        onBegin={() => {
          game.markStarted();
          setShowSplash(false);
        }}
        onReset={game.onRestart}
        hasProgress={hasSavedProgress}
      />
    );
  }

  // Level 0 screens (and briefing) run chrome-free - no Header, no GuidePanel.
  // The Level 1 Complete celebration is a full-bleed moment too - same
  // treatment as the Clearance Cleared screen.
  const isLevel0Chrome =
    state.screen === 'briefing' ||
    state.screen.startsWith('l0-') ||
    state.screen === 'level-1-complete' ||
    state.screen === 'level-2-complete';
  // The conversation-report screen is a moment, not a panel. The Guide
  // doesn't have anything relevant to say while it's up, so hide it -
  // otherwise it sits beside the report showing empty section headers.
  const isReportMoment = state.screen === 'conversation-report';
  const showGuide = !isLevel0Chrome && !isReportMoment;
  // The guided tour only has content for the Portfolio and Partner Detail
  // screens. Scope both the Help affordance and the overlay render to those
  // two so it can't leak onto screens with no matching targets (e.g. the
  // Debrief, Round Select) and render as a stray, unanchored banner.
  const screenHasTutorial =
    state.screen === 'portfolio' || state.screen === 'partner-detail';
  const selectedPartner =
    state.selectedPartnerId
      ? state.partners.find((p) => p.persona.id === state.selectedPartnerId) ?? null
      : state.conversationInProgress
        ? state.partners.find((p) => p.persona.id === state.conversationInProgress!.partnerId) ?? null
        : null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100vh', overflow: 'hidden' }}>
      {!isLevel0Chrome && (
        <Header
          currentRound={state.currentRound}
          screen={state.screen}
          onTutorial={screenHasTutorial ? () => setShowTutorial(true) : undefined}
          onRoundSelect={() => game.goToScreen('round-select')}
        />
      )}

      <div style={{ flex: 1, minHeight: 0, overflow: 'hidden', display: 'flex' }}>
        {/* Guide panel */}
        {showGuide && (
          <GuidePanel
            screen={state.screen}
            currentRound={state.currentRound}
            selectedPartner={selectedPartner}
            conversationPhase={state.conversationInProgress?.phaseIndex ?? 0}
            conversationComplete={
              state.conversationInProgress
                ? state.conversationInProgress.choices.length >= 3
                : false
            }
          />
        )}

        {/* Main content. overflow-y auto (not hidden) so that on a short
            viewport - a windowed browser after ESC-ing out of fullscreen, or
            a limited-size LMS iframe - content that exceeds the height scrolls
            rather than being clipped and unreachable. */}
        <div style={{ flex: 1, minWidth: 0, minHeight: 0, overflow: 'hidden auto', display: 'flex', flexDirection: 'column' }}>
          {state.screen === 'briefing' && (
            <BriefingScreen
              hasCleared={state.level0Progress.cleared}
              // Always route through Market Select + Character Build,
              // even for cleared returning learners. Both screens
              // pre-fill from the persisted learnerProfile so the
              // returner can just click Continue twice if they want
              // to keep their previous choices, or change them on
              // the way through. The clearance activities themselves
              // are still skipped for cleared learners - that's
              // gated downstream of Character Build.
              onStart={() => game.goToScreen('l0-market-select')}
            />
          )}
          {state.screen === 'l0-market-select' && (
            <ClearanceShell currentScreen={state.screen}>
              <MarketSelectScreen
                selected={state.learnerProfile.market}
                onSelect={game.setLearnerMarket}
                onContinue={() => game.goToScreen('l0-character-build')}
              />
            </ClearanceShell>
          )}
          {state.screen === 'l0-character-build' && (
            <ClearanceShell currentScreen={state.screen}>
              <CharacterBuildScreen
                selectedAvatarId={state.learnerProfile.avatarId}
                selectedArchetype={state.learnerProfile.archetype}
                playerName={state.learnerProfile.playerName}
                onSelectAvatar={game.setLearnerAvatar}
                onSelectArchetype={game.setLearnerArchetype}
                // Cleared learners jump to the Round Select hub after
                // confirming / changing their regime + persona.
                // Exception: if they switched to a regime they haven't
                // cleared under, route through the Call Audit for the
                // new regime first (the phrase set and compliance rules
                // differ per regime). Fresh learners still go through
                // the full clearance from GM Chat onwards.
                onContinue={() => {
                  if (!state.level0Progress.cleared) {
                    game.goToScreen('l0-gm-chat');
                    return;
                  }
                  const currentRegime =
                    state.learnerProfile.market?.parityRegime ?? null;
                  const clearedFor = state.level0Progress.clearedForRegime;
                  if (currentRegime && currentRegime !== clearedFor) {
                    // Route back to Round Select once the audit finishes -
                    // consumed by finishLevel0Activity in the useGame
                    // reducer.
                    game.requestReturnToAfterActivity('round-select');
                    game.goToScreen('l0-email-audit');
                    return;
                  }
                  game.goToScreen('round-select');
                }}
              />
            </ClearanceShell>
          )}
          {state.screen === 'l0-gm-chat' && (
            <ClearanceShell currentScreen={state.screen}>
              <GameMasterChatScreen
                playerName={state.learnerProfile.playerName}
                retryItemIds={state.level0RetryItemIds}
                // Prior Day one answers (gm item ids are A#/B#) - on resume
                // these questions are skipped. Each new answer is recorded
                // immediately via onAnswer, so onComplete just advances.
                answeredResults={state.level0Progress.knowledgeCheckResults.filter((r) =>
                  /^[AB]\d+$/.test(r.itemId),
                )}
                onAnswer={(result) => game.recordKnowledgeCheckResults([result])}
                onComplete={() =>
                  game.finishLevel0Activity('l0-dashboard-hotspot', [])
                }
              />
            </ClearanceShell>
          )}
          {state.screen === 'l0-dashboard-hotspot' && (
            <ClearanceShell currentScreen={state.screen}>
              <DashboardHotspotScreen
                retryItemIds={state.level0RetryItemIds}
                onComplete={(results) =>
                  game.finishLevel0Activity('l0-email-audit', results)
                }
              />
            </ClearanceShell>
          )}
          {state.screen === 'l0-email-audit' && (
            <ClearanceShell currentScreen={state.screen}>
              <EmailAuditScreen
                regime={state.learnerProfile.market?.parityRegime ?? null}
                retryItemIds={state.level0RetryItemIds}
                onComplete={(results) => {
                  // Cleared learners who came here via the regime-change
                  // path (Character Build set level0ReturnTo to
                  // 'round-select') should have their clearedForRegime
                  // snapshot refreshed so the routing doesn't re-fire on
                  // the next visit under the same regime. Fresh clearance
                  // path also refreshes it - harmless duplicate work,
                  // simpler than branching.
                  if (state.level0Progress.cleared) {
                    game.markClearedForCurrentRegime();
                  }
                  game.finishLevel0Activity('l0-mini-scenarios', results);
                }}
              />
            </ClearanceShell>
          )}
          {state.screen === 'l0-mini-scenarios' && (
            <ClearanceShell currentScreen={state.screen}>
              <MiniScenariosScreen
                regime={state.learnerProfile.market?.parityRegime ?? null}
                retryItemIds={state.level0RetryItemIds}
                onComplete={(results) =>
                  game.finishLevel0Activity('l0-issue-tree-reveal', results)
                }
              />
            </ClearanceShell>
          )}
          {state.screen === 'l0-issue-tree-reveal' && (
            <ClearanceShell currentScreen={state.screen}>
              <IssueTreeRevealScreen
                onComplete={() => game.finishLevel0Activity('l0-clearance-summary', [])}
              />
            </ClearanceShell>
          )}
          {state.screen === 'l0-clearance-summary' && (
            <ClearanceShell currentScreen={state.screen}>
              <ClearanceSummaryScreen
                results={state.level0Progress.knowledgeCheckResults}
                regime={state.learnerProfile.market?.parityRegime ?? null}
                onContinue={(cleared, scorePct) => {
                  game.markLevel0Cleared();
                  if (cleared) {
                    xapiClearancePassed(scorePct * 100);
                    xapiLevelMilestone('L0', { roundsCompleted: 0 });
                    // Show the celebration before the tutorial fires.
                    game.goToScreen('l0-cleared-celebration');
                  } else {
                    // "Continue anyway" path - skip the celebration.
                    // Tutorial fires from the state.screen === 'portfolio'
                    // watcher above, once the learner actually lands on
                    // Portfolio via Round Select.
                    game.goToScreen('round-select');
                  }
                }}
                onRetry={(activityScreen, itemMatcher) =>
                  game.requestLevel0Retry(activityScreen, itemMatcher)
                }
              />
            </ClearanceShell>
          )}
          {state.screen === 'l0-cleared-celebration' && (
            <ClearedCelebrationScreen
              playerName={state.learnerProfile.playerName}
              archetype={state.learnerProfile.archetype}
              avatarId={state.learnerProfile.avatarId}
              onContinue={() => {
                // Tutorial fires from the state.screen === 'portfolio'
                // watcher above, once the learner actually lands on
                // Portfolio via Round Select.
                game.goToScreen('round-select');
              }}
            />
          )}
          {state.screen === 'round-select' && (
            <RoundSelectScreen
              roundStars={state.roundStars}
              onEnterRound={game.onEnterRound}
              onViewDebrief={game.onViewDebrief}
            />
          )}
          {/* One-time sim disclaimer: mandatory acknowledge gate on the
              first Round Select entry after clearance (the threshold into
              the sim), once the learner has met eRPD / Brand.com / the key
              OTA in clearance. Fires once ever via disclaimerAcknowledged. */}
          {state.screen === 'round-select' && !state.disclaimerAcknowledged && (
            <DisclaimerModal onAcknowledge={game.acknowledgeDisclaimer} />
          )}
          {state.screen === 'portfolio' && (
            <PortfolioScreen
              partners={(() => {
                // The learner must only ever see the three partners for
                // this round (one priority + two distractors from
                // portfolioByRound), never the full roster. The mapping
                // is the source of truth - it lists priority + distractors
                // by partner id and ignores parityRegime, so the same
                // distractor record can appear on multiple regimes'
                // portfolios without per-regime clones.
                //
                // If no market is set (e.g. a DevNav jump straight to the
                // portfolio, skipping Market Select) fall back to No
                // Parity so the round still resolves to three cards
                // rather than dumping every partner and regime variant.
                const regime =
                  state.learnerProfile.market?.parityRegime ?? 'none';
                const ids =
                  getPortfolioForRound(regime, state.currentRound) ??
                  getPortfolioForRound('none', state.currentRound);
                // A truly unmapped round (out of range) renders nothing
                // rather than falling back to the whole roster. Map in
                // id order (not initialPartners order) so the cards render
                // in the mapping's order - the priority's slot cycles
                // across rounds, so its position isn't a tell either.
                return ids
                  ? ids
                      .map((id) =>
                        state.partners.find((p) => p.persona.id === id),
                      )
                      .filter((p): p is NonNullable<typeof p> => !!p)
                  : [];
              })()}
              // Merge actionsThisRound + previouslyEngagedThisRound so
              // a wrong-pick partner from before a retake still reads
              // as "Engaged this round" on their portfolio card.
              actionsThisRound={[
                ...state.actionsThisRound,
                ...state.previouslyEngagedThisRound,
              ]}
              marketContext={state.marketContext}
              onSelectPartner={game.onSelectPartner}
              onReturnToRoundSelect={() => game.goToScreen('round-select')}
            />
          )}
          {state.screen === 'partner-detail' &&
            (() => {
              const partner = state.selectedPartnerId
                ? state.partners.find(
                    (p) => p.persona.id === state.selectedPartnerId,
                  )
                : undefined;
              // Guard against a desync (selectedPartnerId set but the
              // record isn't in state.partners) - render a way back rather
              // than crash on partner.persona or show a blank screen.
              if (!partner) {
                return (
                  <ConversationMissing onBack={game.onBackToPortfolio} />
                );
              }
              return (
            <PartnerDetailScreen
              partner={partner}
              currentRound={state.currentRound}
              alreadyEngaged={isAlreadyEngaged(state, partner.persona.id)}
              personaId={state.learnerProfile.archetype?.id ?? null}
              issueTreeHelperStates={state.issueTreeHelperStates}
              onSetIssueTreeHelperState={game.setIssueTreeHelperState}
              hasOpenedIssueTreeHelper={state.hasOpenedIssueTreeHelper}
              onMarkIssueTreeHelperOpened={game.markIssueTreeHelperOpened}
              onStartConversation={game.onStartConversation}
              onBack={game.onBackToPortfolio}
            />
              );
            })()}
          {state.screen === 'conversation' &&
            (() => {
              const conv = state.conversationInProgress;
              if (!conv) return null;
              const partner = state.partners.find(
                (p) => p.persona.id === conv.partnerId,
              );
              // Guard the same desync as the partner-detail branch: a
              // conversation whose partner record isn't in state.partners
              // renders a way back rather than crashing on the `!` assertion.
              if (!partner) {
                return <ConversationMissing onBack={game.onBackToPortfolio} />;
              }
              const commonProps = {
                partner,
                currentRound: state.currentRound,
                conversation: conv,
                onChoice: game.onConversationChoice,
                onEnd: game.onEndConversation,
                onBack: game.onBackToPortfolio,
              };
              return conv.shape === 'branching' ? (
                <BranchingConversationScreen {...commonProps} />
              ) : (
                <ConversationScreen {...commonProps} />
              );
            })()}
          {state.screen === 'conversation-report' && state.lastConversationGrade && (
            <ConversationReportScreen
              grade={state.lastConversationGrade}
              partners={state.partners}
              personaId={state.learnerProfile.archetype?.id ?? null}
              bestStars={
                state.roundStars[state.lastConversationGrade.round] ??
                state.lastConversationGrade.stars
              }
              onContinue={game.onContinueAfterReport}
              onRetake={game.onRetakeAfterReport}
            />
          )}
          {state.screen === 'level-1-complete' && (
            <Level1CompleteScreen
              playerName={state.learnerProfile.playerName}
              archetype={state.learnerProfile.archetype}
              avatarId={state.learnerProfile.avatarId}
              onContinue={game.onContinueAfterLevel1Complete}
              ctaLabel={
                state.gameComplete ? 'See your debrief' : 'Continue to Level 2'
              }
            />
          )}
          {state.screen === 'level-2-complete' && (
            <Level2CompleteScreen
              playerName={state.learnerProfile.playerName}
              archetype={state.learnerProfile.archetype}
              avatarId={state.learnerProfile.avatarId}
              onContinue={game.onContinueAfterLevel2Complete}
            />
          )}
          {state.screen === 'debrief' && game.score && (
            <DebriefScreen
              score={game.score}
              partners={state.partners}
              engagedPartnerIds={state.engagedPartnerIds}
              roundStars={state.roundStars}
              roundAttempts={state.roundAttempts}
              regime={state.learnerProfile.market?.parityRegime ?? null}
              personaId={state.learnerProfile.archetype?.id ?? null}
              learnerProfile={state.learnerProfile}
              onPlayAgain={game.onPlayAgain}
              onPracticeRound={game.onStartPracticeRound}
            />
          )}
        </div>
      </div>

      {showTutorial && screenHasTutorial && (
        <TutorialOverlay
          // Route the Help icon to the step set matching the current
          // screen. Anywhere outside Partner Detail falls back to the
          // Portfolio tour - the only two tour shapes today.
          mode={state.screen === 'partner-detail' ? 'partner-detail' : 'portfolio'}
          onClose={() => setShowTutorial(false)}
          onStartGame={() => setShowTutorial(false)}
        />
      )}

      <FeedbackButton
        context={{
          screen: state.screen,
          currentRound: state.currentRound,
          partnerName:
            selectedPartner?.persona.companyName ??
            selectedPartner?.persona.propertyName ??
            null,
          regime: state.learnerProfile.market?.parityRegime ?? null,
          playerName: state.learnerProfile.playerName ?? null,
        }}
      />

      {/* Transient "Progress saved" confirmation on clearance activity completion. */}
      <AnimatePresence>
        {showSavedToast && (
          <motion.div
            key="progress-saved"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.25 }}
            style={{
              position: 'fixed',
              top: 16,
              left: '50%',
              transform: 'translateX(-50%)',
              zIndex: 9999,
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              // Darker than --success (#008a0e, ~4.4:1) so white text clears
              // WCAG AA (~6.8:1).
              background: '#006b0b',
              color: 'var(--white)',
              padding: '8px 16px',
              borderRadius: 999,
              fontSize: 13,
              fontWeight: 700,
              boxShadow: '0 6px 20px rgba(0,0,0,0.35)',
            }}
          >
            <Check size={14} strokeWidth={3} />
            Progress saved
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
