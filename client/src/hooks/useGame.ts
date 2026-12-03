import { useState, useCallback, useEffect, useRef } from 'react';
import type {
  GameState,
  LearnerMarket,
  LearnerStrength,
  CharacterArchetype,
  KnowledgeCheckResult,
  IssueTreeHelperState,
} from '../types';
import {
  createInitialState,
  selectPartner,
  startConversation,
  processConversationChoice,
  endConversation,
  advanceRound,
  enterRound,
  resetRoundForRetake,
  resetForPlayAgain,
  startPracticeRound,
  calculateScore,
  firstUnclearedRound,
} from '../engine/gameEngine';
import {
  loadPersistedState,
  loadResumeState,
  savePersistedState,
  clearPersistedState,
  getLmsStudentName,
} from '../util/persistence';
import { isXapiLaunch, xapiInitialized, xapiClearanceItem } from '../util/xapi';

export function useGame() {
  const [state, setState] = useState<GameState>(() => {
    const persisted = loadPersistedState();
    // The LMS launch name (first name) is authoritative: the learner can't
    // rename themselves in-sim, so it always wins over a persisted value -
    // which may be stale (e.g. a full name stored by an earlier build).
    const lmsName = getLmsStudentName();
    if (persisted) {
      return createInitialState({
        learnerProfile: lmsName
          ? { ...persisted.learnerProfile, playerName: lmsName }
          : persisted.learnerProfile,
        level0Cleared: persisted.level0Cleared,
        level0ClearedForRegime: persisted.level0ClearedForRegime,
        roundStars: persisted.roundStars,
        tutorialShown: persisted.tutorialShown,
        partnerDetailTutorialShown: persisted.partnerDetailTutorialShown,
        disclaimerAcknowledged: persisted.disclaimerAcknowledged,
        resumeScreen: persisted.level0ResumeScreen,
        knowledgeCheckResults: persisted.level0KnowledgeCheckResults,
      });
    }
    // Fresh boot - seed playerName from the LMS name so the GM chat and
    // celebration screens address the learner correctly from the start.
    if (lmsName) {
      const fresh = createInitialState();
      return {
        ...fresh,
        learnerProfile: { ...fresh.learnerProfile, playerName: lmsName },
      };
    }
    return createInitialState();
  });

  // Fire the session-start statement once, and in an LMS launch hydrate the
  // durable slice from the LRS State API (the cross-device source of truth).
  // Runs once on mount, before the learner has navigated past the splash, so
  // rebuilding the initial state from the resume document is safe.
  const hydratedRef = useRef(false);
  // Tracks whether the learner has left the splash (clicked Begin). The LRS
  // hydrate only applies while this is false (still on the splash) - which is
  // safe regardless of what localStorage seeded, so a cross-device returner
  // with stale local state still gets the authoritative LRS document, and a
  // learner who has already started playing is never yanked back.
  const startedRef = useRef(false);
  // Gate durable persistence until the LRS hydrate below has settled, so the
  // mount-time persist effect can't PUT empty/default state over the
  // learner's real resume document before we've read it (a cross-device
  // progress wipe). Outside an LMS there's nothing to hydrate, so persistence
  // can start immediately.
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => {
    xapiInitialized();
    if (!isXapiLaunch()) {
      // Intentional: no LRS to hydrate from, so unblock persistence at once.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setHydrated(true);
      return;
    }
    if (hydratedRef.current) return;
    hydratedRef.current = true;
    // No cancel-on-cleanup on purpose: StrictMode mounts the effect twice,
    // and cancelling the only in-flight fetch left cross-device resume never
    // applying in dev. hydratedRef already guards against a double-apply.
    void (async () => {
      const resumed = await loadResumeState();
      if (resumed) {
        // Launch name wins over the resumed (possibly stale) playerName.
        const lmsName = getLmsStudentName();
        setState((s) => {
          // Apply the LRS resume only while the learner is still on the splash
          // (hasn't clicked Begin). Safe regardless of what localStorage
          // seeded - a cross-device returner with stale local state still gets
          // the authoritative LRS document - and never yanks a learner who has
          // already started playing (e.g. on a pathologically slow LRS).
          if (startedRef.current) return s;
          // Merge progress across BOTH channels (the localStorage seed in `s`
          // and the LRS `resumed`) instead of letting the LRS replace it.
          // Stars only ever go up, so take the max per round and OR the cleared
          // flag. This heals the "finished 20 rounds but relaunch shows fewer"
          // case where one channel lagged or an out-of-order write regressed -
          // whichever source has the round keeps it.
          const mergedStars: GameState['roundStars'] = { ...resumed.roundStars };
          for (const [r, st] of Object.entries(s.roundStars)) {
            const rn = Number(r);
            if ((st ?? 0) > (mergedStars[rn] ?? 0)) mergedStars[rn] = st;
          }
          return createInitialState({
            learnerProfile: lmsName
              ? { ...resumed.learnerProfile, playerName: lmsName }
              : resumed.learnerProfile,
            level0Cleared: s.level0Progress.cleared || resumed.level0Cleared,
            level0ClearedForRegime:
              resumed.level0ClearedForRegime ?? s.level0Progress.clearedForRegime,
            roundStars: mergedStars,
            tutorialShown: resumed.tutorialShown || s.tutorialShown,
            partnerDetailTutorialShown:
              resumed.partnerDetailTutorialShown || s.partnerDetailTutorialShown,
            disclaimerAcknowledged:
              resumed.disclaimerAcknowledged || s.disclaimerAcknowledged,
            resumeScreen: resumed.level0ResumeScreen,
            knowledgeCheckResults: resumed.level0KnowledgeCheckResults,
          });
        });
      }
      setHydrated(true);
    })();
  }, []);

  // Persist the durable slice of state whenever any of its inputs change.
  // Tracked fields are intentionally narrow so we don't write to storage on
  // every screen transition.
  const lastPersistedRef = useRef<string>('');
  useEffect(() => {
    // Don't write anything until the LRS hydrate has settled - otherwise the
    // first mount-time run would PUT empty/default state over the learner's
    // real resume document (cross-device wipe). See the hydrate effect above.
    if (!hydrated) return;
    // While mid-clearance, also react to the clearance position + the
    // number of completed knowledge checks so partial clearance progress
    // is checkpointed. Outside clearance these contribute nothing, so
    // ordinary screen transitions still don't trigger a write (keeps the
    // LMS State PUTs infrequent).
    const inClearance =
      !state.level0Progress.cleared && state.screen.startsWith('l0-');
    const snapshot = JSON.stringify({
      profile: state.learnerProfile,
      cleared: state.level0Progress.cleared,
      clearedForRegime: state.level0Progress.clearedForRegime,
      stars: state.roundStars,
      disclaimerAcknowledged: state.disclaimerAcknowledged,
      l0Screen: inClearance ? state.screen : null,
      l0Checks: inClearance ? state.level0Progress.knowledgeCheckResults.length : 0,
    });
    if (snapshot !== lastPersistedRef.current) {
      lastPersistedRef.current = snapshot;
      savePersistedState(state);
    }
  }, [
    hydrated,
    state.learnerProfile,
    state.level0Progress.cleared,
    state.level0Progress.clearedForRegime,
    state.roundStars,
    state,
  ]);

  // Flush the durable slice when the page is being hidden / torn down, so
  // a learner who closes the tab or navigates away mid-activity keeps the
  // progress they had (the normal effect above only fires on state change,
  // which can miss the final moments before an unload).
  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);
  useEffect(() => {
    const flush = () => savePersistedState(stateRef.current);
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  const goToScreen = useCallback((screen: GameState['screen']) => {
    setState((s) => ({ ...s, screen }));
  }, []);

  // Marks that the learner has left the splash (clicked Begin/Resume). After
  // this, a late LRS hydrate won't overwrite their in-session state.
  const markStarted = useCallback(() => {
    startedRef.current = true;
  }, []);

  /**
   * Open the Debrief from Round Select. The Debrief only renders when
   * gameComplete is true (score is gated on it), so set the flag as we
   * route there. Non-destructive - roundStars and progress are untouched.
   */
  const onViewDebrief = useCallback(() => {
    setState((s) => ({ ...s, screen: 'debrief', gameComplete: true }));
  }, []);

  const onSelectPartner = useCallback((partnerId: string) => {
    setState((s) => selectPartner(s, partnerId));
  }, []);

  const onStartConversation = useCallback((partnerId: string) => {
    setState((s) => startConversation(s, partnerId));
  }, []);

  const onConversationChoice = useCallback((optionId: string) => {
    setState((s) => processConversationChoice(s, optionId));
  }, []);

  const onEndConversation = useCallback(() => {
    setState((s) => endConversation(s));
  }, []);

  /**
   * Acknowledge the conversation report and continue. In normal play
   * this advances to the next round (or debrief at game end). In
   * Practice Mode it routes back to Round Select (the hub) so replaying
   * a completed round doesn't dump the learner on the Debrief; from the
   * hub they can pick another round or open their debrief.
   */
  const onContinueAfterReport = useCallback(() => {
    setState((s) => {
      if (s.isPracticeMode) {
        return {
          ...s,
          screen: 'round-select',
          isPracticeMode: false,
          // Restore currentRound to the genuine next round - startPracticeRound
          // left it pointing at the replayed earlier round. Without this the
          // engine's currentRound stays stale until a reload.
          currentRound: firstUnclearedRound(s.roundStars) ?? s.currentRound,
          lastConversationGrade: null,
          conversationInProgress: null,
          selectedPartnerId: null,
        };
      }
      const advanced = advanceRound(s);
      return {
        ...advanced,
        lastConversationGrade: null,
        conversationInProgress: null,
        selectedPartnerId: null,
      };
    });
  }, []);

  /**
   * From the Debrief screen, replay a specific round with partners
   * reset to their baseline state. Used by Practice Mode to chase
   * higher star scores on previously-played rounds.
   */
  const onStartPracticeRound = useCallback((round: number) => {
    setState((s) => startPracticeRound(s, round));
  }, []);

  /**
   * Enter the tapped round from the Round Select hub. If the round is
   * the current one, drop straight into its portfolio. If it's an
   * earlier round the learner wants to retry (fewer than 3 stars),
   * fall back to Practice Mode so their state resets to that round's
   * baseline and their stars can only go up.
   */
  const onEnterRound = useCallback((round: number) => {
    setState((s) => {
      // Decide main-run vs practice off the SAME source Round Select uses to
      // mark the "Current" tile - the first uncleared round derived from
      // roundStars - NOT the engine's mutable `currentRound`. After a practice
      // replay of an earlier round, `currentRound` is left pointing at that
      // earlier round; keying off it would then wrongly drop the genuine next
      // round into Practice Mode (breaking advanceRound, the Level
      // celebrations, and the milestone xAPI) until a reload. firstUnclearedRound
      // is immune to that.
      const cleared = (s.roundStars[round] ?? 0) >= 1;
      const activeRound = firstUnclearedRound(s.roundStars);
      if (round === activeRound && !cleared) {
        return enterRound(s, round);
      }
      return startPracticeRound(s, round);
    });
  }, []);

  /**
   * Acknowledge a 0-star round and ask for a retake. The engine
   * restores the engaged partner from the snapshot captured at
   * conversation start, returns the action budget for the round, and
   * routes the learner back to the portfolio.
   */
  const onRetakeAfterReport = useCallback(() => {
    setState((s) => resetRoundForRetake(s));
  }, []);

  /**
   * Flip the one-time flag that records the learner has opened the
   * Issue Tree Helper at least once. Used to lift the Round 1
   * Begin Conversation gate. Idempotent.
   */
  const markIssueTreeHelperOpened = useCallback(() => {
    setState((s) => (s.hasOpenedIssueTreeHelper ? s : { ...s, hasOpenedIssueTreeHelper: true }));
  }, []);

  const onBackToPortfolio = useCallback(() => {
    setState((s) => ({
      ...s,
      screen: 'portfolio',
      selectedPartnerId: null,
      conversationInProgress: null,
    }));
  }, []);

  /**
   * Continue from the Level 1 Complete celebration. Now that Level 2
   * (rounds 11+) is authored, advanceRound reaches this screen as a
   * mid-journey milestone: it has already advanced the state to round
   * 11 and left gameComplete false, so Continue carries on into Level 2
   * via Round Select. The legacy terminal case (no Level 2 content, so
   * advanceRound set gameComplete true) still routes to the debrief.
   */
  const onContinueAfterLevel1Complete = useCallback(() => {
    setState((s) =>
      s.gameComplete
        ? { ...s, screen: 'debrief' }
        : { ...s, screen: 'round-select' },
    );
  }, []);

  /**
   * Continue from the Level 2 Complete celebration into the Debrief /
   * summary. gameComplete is set true by advanceRound when it routes
   * here; the flip below covers the DevNav jump path.
   */
  const onContinueAfterLevel2Complete = useCallback(() => {
    setState((s) => ({ ...s, screen: 'debrief', gameComplete: true }));
  }, []);

  const onRestart = useCallback(() => {
    clearPersistedState();
    // Re-seed the learner's name from the LMS launch actor, same as the
    // initial boot - a reset wipes saved progress, but the learner's
    // LMS-provided identity should survive (otherwise the name reverts to
    // the Name_Var placeholder). No-ops to the default outside an LMS.
    const lmsName = getLmsStudentName();
    const fresh = createInitialState();
    setState(
      lmsName
        ? { ...fresh, learnerProfile: { ...fresh.learnerProfile, playerName: lmsName } }
        : fresh,
    );
  }, []);

  /**
   * Replay the sim without wiping clearance or the learner profile.
   * Called from the Debrief 'Play Again' button. See
   * engine.resetForPlayAgain for what survives and what doesn't.
   * The useEffect above will persist the freshened state on the
   * next render so a mid-run reload lands on the same fresh slate.
   */
  const onPlayAgain = useCallback(() => {
    setState((s) => resetForPlayAgain(s));
  }, []);

  // ── Level 0 learner-profile setters ──

  const setLearnerMarket = useCallback((market: LearnerMarket) => {
    setState((s) => ({
      ...s,
      learnerProfile: { ...s.learnerProfile, market },
    }));
  }, []);

  const setLearnerStrengths = useCallback((strengths: LearnerStrength[]) => {
    setState((s) => ({
      ...s,
      learnerProfile: { ...s.learnerProfile, strengths },
    }));
  }, []);

  const setLearnerArchetype = useCallback((archetype: CharacterArchetype) => {
    setState((s) => ({
      ...s,
      learnerProfile: { ...s.learnerProfile, archetype },
    }));
  }, []);

  const setLearnerAvatar = useCallback((avatarId: string) => {
    setState((s) => ({
      ...s,
      learnerProfile: { ...s.learnerProfile, avatarId },
    }));
  }, []);

  const setLearnerName = useCallback((playerName: string) => {
    setState((s) => ({
      ...s,
      learnerProfile: { ...s.learnerProfile, playerName },
    }));
  }, []);

  const recordKnowledgeCheckResults = useCallback((results: KnowledgeCheckResult[]) => {
    setState((s) => ({
      ...s,
      level0Progress: {
        ...s.level0Progress,
        knowledgeCheckResults: [...s.level0Progress.knowledgeCheckResults, ...results],
      },
    }));
  }, []);

  /**
   * Set the return-to screen for the next Level 0 activity completion.
   * Consumed by finishLevel0Activity below - the activity that completes
   * next routes there instead of its default next screen. Used by the
   * cleared-learner-changing-regime path in App.tsx to route through
   * the Call Audit and back to Round Select without redoing the rest
   * of clearance.
   */
  const requestReturnToAfterActivity = useCallback(
    (target: GameState['screen']) => {
      setState((s) => ({ ...s, level0ReturnTo: target }));
    },
    [],
  );

  /**
   * Record results from a Level 0 activity AND navigate. If a return-to
   * screen is set (via requestLevel0Retry), navigates there instead of
   * the activity's default next screen, then clears the return-to.
   */
  const finishLevel0Activity = useCallback(
    (defaultNext: GameState['screen'], results: KnowledgeCheckResult[]) => {
      // xAPI: one `answered` per knowledge-check item (granular trail;
      // no-ops when EMIT_GRANULAR is off or outside an LMS launch).
      results.forEach((r) => xapiClearanceItem(r.itemId, r.correct));
      setState((s) => {
        const target = s.level0ReturnTo ?? defaultNext;
        return {
          ...s,
          screen: target,
          level0ReturnTo: null,
          level0RetryItemIds: null,
          level0Progress: {
            ...s.level0Progress,
            knowledgeCheckResults: [
              ...s.level0Progress.knowledgeCheckResults,
              ...results,
            ],
          },
        };
      });
    },
    [],
  );

  /** Mark the Portfolio tutorial as having been auto-shown. */
  const markTutorialShown = useCallback(() => {
    setState((s) => ({ ...s, tutorialShown: true }));
  }, []);

  /** Mark the Partner Detail tutorial as having been auto-shown. */
  const markPartnerDetailTutorialShown = useCallback(() => {
    setState((s) => ({ ...s, partnerDetailTutorialShown: true }));
  }, []);

  /** Mark the one-time sim disclaimer as acknowledged. */
  const acknowledgeDisclaimer = useCallback(() => {
    setState((s) => ({ ...s, disclaimerAcknowledged: true }));
  }, []);

  /**
   * Persist Issue Tree Helper picks for a partner-round so the
   * learner can close the drawer to peek at data and resume their
   * picks on reopen. Resets only on full restart / practice-round
   * entry (handled by the engine).
   */
  const setIssueTreeHelperState = useCallback(
    (partnerId: string, round: number, helperState: IssueTreeHelperState) => {
      const key = `${partnerId}-${round}`;
      setState((s) => ({
        ...s,
        issueTreeHelperStates: {
          ...s.issueTreeHelperStates,
          [key]: helperState,
        },
      }));
    },
    [],
  );


  /**
   * Mark Level 0 as cleared so the Briefing button adapts on a return
   * visit. Also snapshots the current regime as `clearedForRegime` so
   * the returning-learner routing can detect a regime change and
   * route through the Call Audit for the new regime.
   */
  const markLevel0Cleared = useCallback(() => {
    setState((s) => ({
      ...s,
      level0Progress: {
        ...s.level0Progress,
        cleared: true,
        clearedForRegime:
          s.learnerProfile.market?.parityRegime ??
          s.level0Progress.clearedForRegime,
      },
    }));
  }, []);

  /**
   * Update `clearedForRegime` to the learner's current regime without
   * changing the cleared flag. Called after a returning cleared
   * learner completes the Call Audit for a new regime - the routing
   * gate that sent them there should not fire again next time until
   * they switch regime once more.
   */
  const markClearedForCurrentRegime = useCallback(() => {
    setState((s) => {
      const regime = s.learnerProfile.market?.parityRegime;
      if (!regime) return s;
      if (s.level0Progress.clearedForRegime === regime) return s;
      return {
        ...s,
        level0Progress: {
          ...s.level0Progress,
          clearedForRegime: regime,
        },
      };
    });
  }, []);

  /**
   * Mark an activity for retry from the Clearance Summary. Identifies
   * which items the learner got wrong (from existing results), drops
   * those wrong results so the new attempt can replace them, and
   * stashes the failed itemIds in level0RetryItemIds so the activity
   * screen can filter itself to only those questions. Correct results
   * stay in place - they don't need redoing. Navigates to the activity
   * with a return-to back to the summary on completion.
   */
  const requestLevel0Retry = useCallback(
    (
      activityScreen: GameState['screen'],
      itemMatcher: (itemId: string) => boolean,
    ) => {
      setState((s) => {
        const activityResults = s.level0Progress.knowledgeCheckResults.filter(
          (r) => itemMatcher(r.itemId),
        );
        const failedItemIds = activityResults
          .filter((r) => !r.correct)
          .map((r) => r.itemId);
        return {
          ...s,
          screen: activityScreen,
          level0ReturnTo: 'l0-clearance-summary',
          level0RetryItemIds: failedItemIds.length > 0 ? failedItemIds : null,
          level0Progress: {
            ...s.level0Progress,
            knowledgeCheckResults: s.level0Progress.knowledgeCheckResults.filter(
              (r) => !(itemMatcher(r.itemId) && !r.correct),
            ),
          },
        };
      });
    },
    [],
  );

  const score = state.gameComplete ? calculateScore(state) : null;

  return {
    state,
    score,
    goToScreen,
    markStarted,
    onSelectPartner,
    onStartConversation,
    onConversationChoice,
    onEndConversation,
    onContinueAfterReport,
    onRetakeAfterReport,
    onStartPracticeRound,
    onEnterRound,
    onViewDebrief,
    onBackToPortfolio,
    onRestart,
    onPlayAgain,
    onContinueAfterLevel1Complete,
    onContinueAfterLevel2Complete,
    setLearnerMarket,
    setLearnerStrengths,
    setLearnerArchetype,
    setLearnerAvatar,
    setLearnerName,
    recordKnowledgeCheckResults,
    finishLevel0Activity,
    requestReturnToAfterActivity,
    requestLevel0Retry,
    markTutorialShown,
    markPartnerDetailTutorialShown,
    acknowledgeDisclaimer,
    setIssueTreeHelperState,
    markIssueTreeHelperOpened,
    markLevel0Cleared,
    markClearedForCurrentRegime,
  };
}
