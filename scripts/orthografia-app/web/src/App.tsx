import { useAuth } from "@clerk/clerk-react";
import { track } from "@vercel/analytics";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MARKETING_EVENTS } from "./lib/marketing/events";
import { captureAttribution, readCampaignId } from "./lib/marketing/attribution";

import type {
  AppScreen,
  DrillItem,
  DrillsPayload,
  ErrorCategory,
  FamiliesPayload,
  GameMode,
  RuleDefinition,
  RulesPayload,
  SessionSummary,
  WordEntry,
  WordsPayload,
} from "./types";
import {
  fetchProgressFromServer,
  isProgressSyncAvailable,
  migrateAllProfilesOnSignIn,
  syncProgressToServer,
} from "./lib/progressSync";
import { gradesWithWords, planDailySession, planWordBatches } from "./lib/session";
import { getRewardGoal, setRewardGoal } from "./lib/settings";
import { loadProgress } from "./lib/storage";
import { buildWeeklyWordSession, getWeeklyRule } from "./lib/weeklyRule";
import { hasLocalConsent, syncConsentToServer } from "./lib/consent";
import {
  canAccessGrade,
  canAccessMode,
  canAccessWeeklyRule,
  canPractice,
  canStartPractice,
  canUseCloudSync,
  FREE_GRADES,
  hasFullContentAccess,
  isPaidTier,
  SUPER_ADMIN_TIER,
} from "./lib/access";
import {
  getActiveProfileId,
  isClerkEnabled,
  setActiveProfileId,
  useSubscription,
  type SubscriptionState,
} from "./lib/subscription";
import { filterWordsForMode, modeAvailableForGrade, MODE_LABELS } from "./lib/modeMeta";
import { modeUsesDrills, planDrillSession } from "./lib/drills";
import { getStreak, getUnlockedBadges } from "./lib/streakBadges";
import { buildMistakeSession } from "./lib/weakness";
import { ConsentScreen } from "./components/ConsentScreen";
import { HomeScreen } from "./components/HomeScreen";
import { PricingScreen } from "./components/PricingScreen";
import { SettingsScreen } from "./components/SettingsScreen";
import { RuleCard } from "./components/RuleCard";
import { SessionSummary as SummaryScreen } from "./components/SessionSummary";
import { TypingExercise } from "./components/TypingExercise";
import { PickExercise } from "./components/PickExercise";
import { MatchingExercise } from "./components/MatchingExercise";
import { DrillExercise } from "./components/DrillExercise";
import { LexiconScreen } from "./components/LexiconScreen";
import { ParentReportScreen } from "./components/ParentReportScreen";
import { WordListsScreen } from "./components/WordListsScreen";
import {
  getActiveList,
  loadWordLists,
  setActiveWordList,
  type WordList,
} from "./lib/wordLists";

const RULES_SEEN_KEY = "orthografia-seen-rules";
const SYNC_ENABLED = isProgressSyncAvailable();

type SessionKind = "daily" | "weekly";

const FREE_SUBSCRIPTION: SubscriptionState = {
  tier: "free",
  active: false,
  planType: "free",
  maxProfiles: 1,
  profiles: [],
  currentPeriodEnd: null,
  isSuperAdmin: false,
  trialStartedAt: null,
  trialEndsAt: null,
  trialActive: false,
  trialDaysLeft: 0,
  loading: false,
  error: null,
};

function AppShell({
  subscription,
  getToken,
  userId,
  isSignedIn = false,
}: {
  subscription: SubscriptionState & {
    refresh?: () => Promise<void>;
    startCheckout?: (plan: "monthly" | "yearly" | "family") => Promise<string | null>;
    openPortal?: () => Promise<string | null>;
  };
  getToken?: () => Promise<string | null>;
  userId?: string | null;
  isSignedIn?: boolean;
}) {
  const [consentGiven, setConsentGiven] = useState(() => hasLocalConsent());
  const [consentPromptForPractice, setConsentPromptForPractice] = useState(false);
  const handleConsentAccepted = useCallback(() => setConsentGiven(true), []);
  const [screen, setScreen] = useState<AppScreen>("home");
  const [words, setWords] = useState<WordEntry[]>([]);
  const [drills, setDrills] = useState<DrillItem[]>([]);
  const [rules, setRules] = useState<RuleDefinition[]>([]);
  const [families, setFamilies] = useState<FamiliesPayload>({});
  const [sessionWords, setSessionWords] = useState<WordEntry[]>([]);
  const [sessionWordBatches, setSessionWordBatches] = useState<WordEntry[][] | null>(null);
  const [sessionDrills, setSessionDrills] = useState<DrillItem[]>([]);
  const [sessionBatches, setSessionBatches] = useState<DrillItem[][] | null>(null);
  const [sessionBanner, setSessionBanner] = useState<string | null>(null);
  const [summary, setSummary] = useState<SessionSummary | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [contentReady, setContentReady] = useState(false);
  const [selectedGrade, setSelectedGrade] = useState(2);
  const [gameMode, setGameMode] = useState<GameMode>("sentence");
  const [activeRule, setActiveRule] = useState<RuleDefinition | null>(null);
  const [sessionKind, setSessionKind] = useState<SessionKind>("daily");
  const [paywallMessage, setPaywallMessage] = useState<string | null>(null);
  const [settingsAddChild, setSettingsAddChild] = useState(false);
  const [activeProfileId, setActiveProfileIdState] = useState<string | null>(() => getActiveProfileId());
  const [progressVersion, setProgressVersion] = useState(0);
  const [listsVersion, setListsVersion] = useState(0);
  const [rewardGoal, setRewardGoalState] = useState(() => getRewardGoal());

  const tier = subscription.tier;
  const canManageProfiles = Boolean(isSignedIn && getToken && subscription.maxProfiles >= 1);
  const showFamilyProfiles =
    canManageProfiles && (subscription.maxProfiles > 1 || subscription.profiles.length > 0);

  const trialActive = Boolean(isSignedIn && subscription.trialActive);
  const trialDaysLeft = isSignedIn ? subscription.trialDaysLeft : 0;
  const trialExpired = Boolean(
    isSignedIn && !isPaidTier(tier) && subscription.trialStartedAt && !subscription.trialActive,
  );
  const needsPurchase = Boolean(isSignedIn && !hasFullContentAccess(tier, trialActive));

  const activeProfile = useMemo(
    () => subscription.profiles.find((p) => p.id === activeProfileId) ?? null,
    [subscription.profiles, activeProfileId],
  );

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("checkout") === "success") {
      void subscription.refresh?.();
      window.history.replaceState({}, "", window.location.pathname);
    }
  }, [subscription]);

  useEffect(() => {
    Promise.all([
      fetch("/content/words.json").then((r) => {
        if (!r.ok) throw new Error("Δεν βρέθηκε το words.json");
        return r.json() as Promise<WordsPayload>;
      }),
      fetch("/content/rules.json")
        .then((r) => (r.ok ? (r.json() as Promise<RulesPayload>) : { rules: [] }))
        .catch(() => ({ rules: [] })),
      fetch("/content/families.json")
        .then((r) => (r.ok ? (r.json() as Promise<FamiliesPayload>) : {}))
        .catch(() => ({})),
      fetch("/content/drills.json")
        .then((r) => (r.ok ? (r.json() as Promise<DrillsPayload>) : { version: 1, drills: [] }))
        .catch(() => ({ version: 1, drills: [] })),
    ])
      .then(([wordsData, rulesData, familiesData, drillsData]) => {
        setWords(wordsData.words);
        setRules(rulesData.rules ?? []);
        setFamilies(familiesData ?? {});
        setDrills(drillsData.drills ?? []);
        const grades = gradesWithWords(wordsData.words);
        if (!grades.has(selectedGrade)) {
          const defaultGrade = grades.has(3) ? 3 : [...grades].sort()[0];
          if (defaultGrade != null) setSelectedGrade(defaultGrade);
        }
        setContentReady(true);
      })
      .catch((err: Error) => {
        setLoadError(err.message);
        setContentReady(true);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load once
  }, []);

  const availableGrades = useMemo(() => gradesWithWords(words), [words]);

  useEffect(() => {
    if (subscription.loading) return;
    if (!canAccessGrade(tier, selectedGrade, trialActive)) {
      const freeFallback = [...FREE_GRADES].find((g) => availableGrades.has(g));
      const anyFallback = [...availableGrades].sort((a, b) => a - b)[0];
      setSelectedGrade(freeFallback ?? anyFallback ?? 2);
    }
  }, [subscription.loading, tier, trialActive, selectedGrade, availableGrades]);

  useEffect(() => {
    if (!showFamilyProfiles) {
      if (activeProfileId) {
        setActiveProfileId(null);
        setActiveProfileIdState(null);
      }
      return;
    }

    const profiles = subscription.profiles;
    if (profiles.length === 0) {
      setActiveProfileId(null);
      setActiveProfileIdState(null);
      return;
    }

    const stored = getActiveProfileId();
    const validStored = stored && profiles.some((p) => p.id === stored);
    const next = validStored ? profiles.find((p) => p.id === stored)! : profiles[0];
    if (next.id !== activeProfileId) {
      setActiveProfileId(next.id);
      setActiveProfileIdState(next.id);
    }
    setSelectedGrade(next.grade);
  }, [showFamilyProfiles, subscription.profiles, activeProfileId]);

  const handleSelectProfile = useCallback(
    (id: string) => {
      if (!id) {
        setActiveProfileId(null);
        setActiveProfileIdState(null);
        setProgressVersion((v) => v + 1);
        return;
      }
      const profile = subscription.profiles.find((p) => p.id === id);
      if (!profile) return;
      setActiveProfileId(id);
      setActiveProfileIdState(id);
      setSelectedGrade(profile.grade >= 2 && profile.grade <= 6 ? profile.grade : 2);
      setProgressVersion((v) => v + 1);
    },
    [subscription.profiles],
  );

  const gradeWords = useMemo(
    () => words.filter((w) => w.grade === selectedGrade),
    [words, selectedGrade],
  );

  useEffect(() => {
    if (subscription.loading) return;
    setGameMode((current) => {
      if (!canAccessMode(tier, current, trialActive)) return "sentence";
      if (!modeAvailableForGrade(current, gradeWords, families, drills, selectedGrade)) {
        return "sentence";
      }
      return current;
    });
  }, [subscription.loading, tier, trialActive, gradeWords, families, drills, selectedGrade]);

  const weeklyRule = useMemo(() => getWeeklyRule(rules, selectedGrade), [rules, selectedGrade]);

  const progressStore = useMemo(
    () => loadProgress(activeProfileId),
    [activeProfileId, progressVersion, screen],
  );

  const streak = getStreak(progressStore);
  const badgeCount = getUnlockedBadges(progressStore).length;

  const handleRewardGoalChange = useCallback((goal: number) => {
    setRewardGoalState(setRewardGoal(goal));
  }, []);

  const practiceHomeHint = useMemo(() => {
    if (screen !== "home") return null;
    return planDailySession(words, progressStore, selectedGrade).homeHint;
  }, [screen, words, progressStore, selectedGrade]);

  const wordListsStore = useMemo(
    () => loadWordLists(activeProfileId),
    [activeProfileId, listsVersion, screen],
  );
  const activeWordList = getActiveList(wordListsStore);
  const activeListLabel =
    activeWordList && activeWordList.wordIds.length > 0
      ? `${activeWordList.name} (${activeWordList.wordIds.length})`
      : null;

  const bumpLists = useCallback(() => setListsVersion((v) => v + 1), []);

  const requireConsentForPractice = useCallback(() => {
    if (isClerkEnabled() || hasLocalConsent()) return true;
    setConsentPromptForPractice(true);
    return false;
  }, []);

  const startListSession = useCallback(
    (list: WordList) => {
      setPaywallMessage(null);
      if (!requireConsentForPractice()) return;
      if (!canStartPractice(isSignedIn, isClerkEnabled())) return;
      if (showFamilyProfiles && !activeProfileId) return;
      if (!canPractice(isSignedIn, isClerkEnabled(), tier, trialActive)) {
        setPaywallMessage(
          trialExpired
            ? "Η δωρεάν δοκιμή έληξε. Αγόρασε συνδρομή για να συνεχίσεις την εξάσκηση."
            : "Η εξάσκηση απαιτεί ενεργή συνδρομή ή δοκιμή.",
        );
        setScreen("pricing");
        return;
      }

      const byId = new Map(words.map((w) => [w.id, w]));
      let session = list.wordIds
        .map((id) => byId.get(id))
        .filter((w): w is WordEntry => Boolean(w));
      if (modeUsesDrills(gameMode)) {
        setSessionBanner("Οι λίστες λέξεων δεν υποστηρίζουν ακόμη αυτόν τον τρόπο. Διάλεξε Πρόταση ή Διάλεξε.");
        return;
      }
      session = filterWordsForMode(session, gameMode, families);
      if (session.length === 0) {
        setSessionBanner("Η λίστα δεν έχει αρκετές λέξεις για αυτόν τον τρόπο εξάσκησης.");
        return;
      }

      setActiveWordList(loadWordLists(activeProfileId), list.id, activeProfileId);
      bumpLists();
      setSessionKind("daily");
      setSessionWords(session);
      setSessionWordBatches(null);
      setSessionDrills([]);
      setSessionBatches(null);
      setSessionBanner(`Λίστα: ${list.name}`);
      setSummary(null);
      setScreen("exercise");
    },
    [
      words,
      gameMode,
      families,
      activeProfileId,
      tier,
      trialActive,
      trialExpired,
      showFamilyProfiles,
      isSignedIn,
      bumpLists,
      requireConsentForPractice,
    ],
  );

  const launchSession = useCallback(
    (kind: SessionKind, mode: GameMode = gameMode) => {
      const store = loadProgress(activeProfileId);

      if (modeUsesDrills(mode)) {
        const plan = planDrillSession(drills, store, selectedGrade, mode);
        if (plan.items.length === 0) {
          setSessionBanner("Δεν υπάρχουν αρκετές ασκήσεις για αυτόν τον τρόπο στην επιλεγμένη τάξη.");
          setSessionWords([]);
          setSessionWordBatches(null);
          setSessionDrills([]);
          setSessionBatches(null);
          setScreen("home");
          return;
        }
        setSessionKind(kind);
        setSessionWords([]);
        setSessionWordBatches(null);
        setSessionDrills(plan.items);
        setSessionBatches(plan.batches);
        setSessionBanner(plan.banner);
        setSummary(null);
        setScreen("exercise");
        return;
      }

      let banner: string | null = null;
      let daily: WordEntry[];
      let wordBatches: WordEntry[][] | null = null;

      if (kind === "weekly" && weeklyRule) {
        daily = buildWeeklyWordSession(words, weeklyRule, selectedGrade, 5);
      } else {
        const plan = planDailySession(words, store, selectedGrade);
        daily = plan.words;
        banner = plan.sessionBanner;
      }

      const modePool = filterWordsForMode(gradeWords, mode, families);
      daily = filterWordsForMode(daily, mode, families);

      if (mode === "tonos") {
        const seen = new Set<string>();
        const tonosPool: WordEntry[] = [];
        for (const w of [...modePool, ...daily]) {
          if (seen.has(w.id)) continue;
          seen.add(w.id);
          tonosPool.push(w);
        }
        const tonosPlan = planWordBatches(tonosPool, store);
        if (tonosPlan.batches.length > 0) {
          daily = tonosPlan.words;
          wordBatches = tonosPlan.batches;
          banner = tonosPlan.banner ?? banner;
        }
      } else if (mode === "matching") {
        daily = modePool.slice(0, Math.min(12, modePool.length));
      } else if (daily.length < 2) {
        daily = modePool.slice(0, Math.min(10, modePool.length));
      }

      if (daily.length === 0) {
        setSessionBanner("Δεν υπάρχουν αρκετές λέξεις για αυτόν τον τρόπο στην επιλεγμένη τάξη.");
        setSessionWords([]);
        setSessionWordBatches(null);
        setSessionDrills([]);
        setSessionBatches(null);
        setScreen("home");
        return;
      }

      setSessionKind(kind);
      setSessionWords(daily);
      setSessionWordBatches(wordBatches);
      setSessionDrills([]);
      setSessionBatches(null);
      setSessionBanner(banner);
      setSummary(null);
      setScreen("exercise");
    },
    [words, drills, selectedGrade, gameMode, weeklyRule, activeProfileId, families, gradeWords],
  );

  const startSession = useCallback(
    (modeOverride?: GameMode) => {
      const mode = modeOverride ?? gameMode;
      setPaywallMessage(null);
      if (!requireConsentForPractice()) return;
      if (!canStartPractice(isSignedIn, isClerkEnabled())) return;
      if (showFamilyProfiles && !activeProfileId) return;
      if (!canPractice(isSignedIn, isClerkEnabled(), tier, trialActive)) {
        setPaywallMessage(
          trialExpired
            ? "Η δωρεάν δοκιμή έληξε. Αγόρασε συνδρομή για να συνεχίσεις την εξάσκηση."
            : "Η εξάσκηση απαιτεί ενεργή συνδρομή ή δοκιμή.",
        );
        setScreen("pricing");
        return;
      }
      if (!canAccessGrade(tier, selectedGrade, trialActive)) {
        setPaywallMessage("Αυτή η τάξη είναι διαθέσιμη με Premium.");
        setScreen("pricing");
        return;
      }
      if (!canAccessMode(tier, mode, trialActive)) {
        setPaywallMessage("Αυτός ο τρόπος εξάσκησης είναι διαθέσιμος με Premium.");
        setScreen("pricing");
        return;
      }

      if (modeOverride) setGameMode(modeOverride);
      setSessionKind("daily");
      const rule = weeklyRule ?? rules.find((r) => r.grades.includes(selectedGrade)) ?? null;
      const seen = JSON.parse(localStorage.getItem(RULES_SEEN_KEY) || "{}") as Record<string, boolean>;
      if (rule && !seen[rule.id] && canAccessWeeklyRule(tier, trialActive)) {
        setActiveRule(rule);
        setScreen("rule");
        return;
      }
      launchSession("daily", mode);
    },
    [
      launchSession,
      rules,
      selectedGrade,
      weeklyRule,
      tier,
      trialActive,
      trialExpired,
      gameMode,
      showFamilyProfiles,
      activeProfileId,
      isSignedIn,
      requireConsentForPractice,
    ],
  );

  const startMistakeSession = useCallback(
    (category: ErrorCategory | null = null) => {
      setPaywallMessage(null);
      if (!requireConsentForPractice()) return;
      if (!canStartPractice(isSignedIn, isClerkEnabled())) return;
      if (showFamilyProfiles && !activeProfileId) return;
      if (!canPractice(isSignedIn, isClerkEnabled(), tier, trialActive)) {
        setPaywallMessage(
          trialExpired
            ? "Η δωρεάν δοκιμή έληξε. Αγόρασε συνδρομή για να συνεχίσεις την εξάσκηση."
            : "Η εξάσκηση απαιτεί ενεργή συνδρομή ή δοκιμή.",
        );
        setScreen("pricing");
        return;
      }
      if (!canAccessGrade(tier, selectedGrade, trialActive)) {
        setPaywallMessage("Αυτή η τάξη είναι διαθέσιμη με Premium.");
        setScreen("pricing");
        return;
      }

      const store = loadProgress(activeProfileId);
      const plan = buildMistakeSession(words, store, selectedGrade, category);
      if (plan.words.length === 0) {
        setPaywallMessage(null);
        setSessionBanner(plan.banner);
        return;
      }

      let mode = plan.suggestedMode;
      if (!canAccessMode(tier, mode, trialActive)) {
        mode = "sentence";
      }
      setGameMode(mode);
      setSessionKind("daily");
      setSessionWords(plan.words);
      setSessionBanner(plan.banner);
      setSummary(null);
      setScreen("exercise");
    },
    [
      words,
      selectedGrade,
      activeProfileId,
      tier,
      trialActive,
      trialExpired,
      showFamilyProfiles,
      isSignedIn,
      requireConsentForPractice,
    ],
  );

  const handleRuleContinue = () => {
    if (activeRule) {
      const seen = JSON.parse(localStorage.getItem(RULES_SEEN_KEY) || "{}") as Record<string, boolean>;
      seen[activeRule.id] = true;
      localStorage.setItem(RULES_SEEN_KEY, JSON.stringify(seen));
    }
    launchSession(sessionKind);
  };

  const handleComplete = (s: SessionSummary) => {
    setSummary(s);
    setProgressVersion((v) => v + 1);
    setScreen("summary");
  };

  const handleSync = async () => {
    if (!canUseCloudSync(tier)) {
      setPaywallMessage("Ο συγχρονισμός με άλλες συσκευές είναι διαθέσιμος με Premium.");
      setScreen("pricing");
      return;
    }
    const auth = { userId, getToken, profileId: activeProfileId };
    const ok = await syncProgressToServer(auth);
    if (!ok) {
      await fetchProgressFromServer(auth);
    }
    setProgressVersion((v) => v + 1);
  };

  const openSettings = useCallback((options?: { addChild?: boolean }) => {
    setSettingsAddChild(Boolean(options?.addChild));
    setScreen("settings");
  }, []);

  const goHomeQuiet = useCallback(() => {
    setSettingsAddChild(false);
    setScreen("home");
  }, []);

  const closeSettings = useCallback(() => {
    setSettingsAddChild(false);
    setScreen("home");
  }, []);

  /** Selecting a practice mode selects it and starts the exercise. */
  const handleModeChange = useCallback(
    (mode: GameMode) => {
      startSession(mode);
    },
    [startSession],
  );

  if (isSignedIn && !consentGiven) {
    return <ConsentScreen onAccepted={handleConsentAccepted} />;
  }

  if (consentPromptForPractice && !consentGiven) {
    return (
      <ConsentScreen
        onAccepted={() => {
          handleConsentAccepted();
          setConsentPromptForPractice(false);
        }}
      />
    );
  }

  if (loadError) {
    return (
      <main className="screen screen--home">
        <p className="error-msg">Σφάλμα: {loadError}</p>
      </main>
    );
  }

  if (!contentReady && !loadError) {
    return (
      <main className="screen screen--home">
        <p className="loading">Φόρτωση…</p>
      </main>
    );
  }

  if (words.length === 0 && !loadError) {
    return (
      <main className="screen screen--home">
        <p className="loading">Δεν υπάρχουν ακόμη λέξεις. Το περιεχόμενο θα ξαναχτιστεί από την αρχή.</p>
      </main>
    );
  }

  const typingModes = new Set(["sentence", "dictation", "error-fix", "scramble", "morphemes"]);
  const pickModes = new Set(["choice", "tonos", "family"]);
  const drillModes = new Set(["endings", "compound", "classify"]);

  return (
    <div className="app">
      {screen === "home" && (
        <HomeScreen
          onOpenSettings={openSettings}
          onOpenPricing={() => setScreen("pricing")}
          onOpenLexicon={() => setScreen("lexicon")}
          onOpenReport={() => setScreen("report")}
          onOpenLists={() => setScreen("lists")}
          onPracticeActiveList={() => {
            if (activeWordList) startListSession(activeWordList);
          }}
          activeListLabel={activeListLabel}
          activeChildName={activeProfile?.name ?? null}
          selectedGrade={selectedGrade}
          availableGrades={availableGrades}
          onGradeChange={setSelectedGrade}
          gameMode={gameMode}
          onModeChange={handleModeChange}
          gradeWords={gradeWords}
          drills={drills}
          families={families}
          tier={tier}
          subscriptionLoading={subscription.loading}
          needsPurchase={needsPurchase}
          showFamilyProfiles={showFamilyProfiles}
          trialActive={trialActive}
          trialExpired={trialExpired}
          isSignedIn={isSignedIn}
          streakCurrent={streak.current}
          streakBest={streak.best}
          badgeCount={badgeCount}
          practiceHomeHint={practiceHomeHint}
          onConsentAccepted={handleConsentAccepted}
        />
      )}

      {screen === "lexicon" && (
        <LexiconScreen
          words={words}
          grade={selectedGrade}
          availableGrades={availableGrades}
          onGradeChange={setSelectedGrade}
          onBack={goHomeQuiet}
          profileId={activeProfileId}
          onOpenLists={() => setScreen("lists")}
          onListsChanged={bumpLists}
        />
      )}

      {screen === "lists" && (
        <WordListsScreen
          words={words}
          profileId={activeProfileId}
          onBack={goHomeQuiet}
          onOpenLexicon={() => setScreen("lexicon")}
          onPracticeList={startListSession}
          onChanged={bumpLists}
        />
      )}

      {screen === "report" && (
        <ParentReportScreen
          store={progressStore}
          childName={activeProfile?.name ?? null}
          grade={selectedGrade}
          words={words}
          onBack={goHomeQuiet}
          onPracticeMistakes={(category) => startMistakeSession(category ?? null)}
        />
      )}

      {screen === "settings" && (
        <SettingsScreen
          onBack={closeSettings}
          onOpenPricing={() => setScreen("pricing")}
          onSyncProgress={handleSync}
          syncEnabled={SYNC_ENABLED}
          tier={tier}
          isSuperAdmin={subscription.isSuperAdmin}
          trialActive={trialActive}
          trialDaysLeft={trialDaysLeft}
          trialExpired={trialExpired}
          autoOpenAddChild={settingsAddChild}
          rewardGoal={rewardGoal}
          onRewardGoalChange={handleRewardGoalChange}
          getToken={getToken}
          isSignedIn={isSignedIn}
          onConsentAccepted={handleConsentAccepted}
          familyProfiles={
            canManageProfiles && getToken
              ? {
                  profiles: subscription.profiles,
                  maxProfiles: subscription.maxProfiles,
                  activeProfileId,
                  getToken,
                  onSelectProfile: handleSelectProfile,
                  onRefreshProfiles: subscription.refresh ?? (async () => {}),
                }
              : undefined
          }
          subscriptionActive={subscription.active}
          currentPeriodEnd={subscription.currentPeriodEnd}
          openPortal={subscription.openPortal}
        />
      )}

      {screen === "pricing" && (
        <>
          {paywallMessage && <p className="pricing-banner">{paywallMessage}</p>}
          <PricingScreen
            onBack={goHomeQuiet}
            tier={tier}
            active={subscription.active}
            currentPeriodEnd={subscription.currentPeriodEnd}
            startCheckout={subscription.startCheckout}
            openPortal={subscription.openPortal}
            onConsentAccepted={handleConsentAccepted}
          />
        </>
      )}

      {screen === "rule" && activeRule && (
        <RuleCard rule={activeRule} onContinue={handleRuleContinue} />
      )}

      {screen === "exercise" && sessionWords.length > 0 && typingModes.has(gameMode) && (
        <TypingExercise
          mode={gameMode as "sentence" | "dictation" | "error-fix" | "scramble" | "morphemes"}
          words={sessionWords}
          families={families}
          sessionBanner={sessionBanner}
          onComplete={handleComplete}
          onQuit={goHomeQuiet}
        />
      )}

      {screen === "exercise" && sessionWords.length > 0 && pickModes.has(gameMode) && (
        <PickExercise
          mode={gameMode as "choice" | "tonos" | "family"}
          words={sessionWords}
          allWords={gradeWords}
          families={families}
          batches={gameMode === "tonos" ? sessionWordBatches : null}
          sessionBanner={sessionBanner}
          profileId={activeProfileId}
          onComplete={handleComplete}
          onQuit={goHomeQuiet}
        />
      )}

      {screen === "exercise" && sessionWords.length > 0 && gameMode === "matching" && (
        <MatchingExercise
          words={sessionWords}
          families={families}
          sessionBanner={sessionBanner}
          onComplete={handleComplete}
          onQuit={goHomeQuiet}
        />
      )}

      {screen === "exercise" && sessionDrills.length > 0 && drillModes.has(gameMode) && (
        <DrillExercise
          title={MODE_LABELS[gameMode]}
          drills={sessionDrills}
          batches={sessionBatches}
          sessionBanner={sessionBanner}
          profileId={activeProfileId}
          onComplete={handleComplete}
          onQuit={goHomeQuiet}
        />
      )}

      {screen === "summary" && summary && (
        <SummaryScreen summary={summary} onHome={goHomeQuiet} />
      )}
    </div>
  );
}

function AuthedApp() {
  const { isSignedIn, getToken, userId } = useAuth();
  const subscription = useSubscription();
  const migratedKeyRef = useRef<string | null>(null);

  const effectiveSubscription = useMemo(() => {
    if (!subscription.isSuperAdmin) return subscription;
    return {
      ...subscription,
      tier: SUPER_ADMIN_TIER,
      active: true,
      planType: SUPER_ADMIN_TIER,
      maxProfiles: Math.max(subscription.maxProfiles, 3),
      isSuperAdmin: true,
    };
  }, [subscription]);

  useEffect(() => {
    captureAttribution();
  }, []);

  useEffect(() => {
    if (!isSignedIn || !userId) return;
    void syncConsentToServer(getToken);
  }, [isSignedIn, getToken, userId]);

  useEffect(() => {
    if (!isSignedIn || !userId) return;
    const guardKey = `signup_tracked:${userId}`;
    if (sessionStorage.getItem(guardKey)) return;
    sessionStorage.setItem(guardKey, "1");
    const cid = readCampaignId();
    void track(MARKETING_EVENTS.signupCompleted, {
      ...(cid ? { cid } : {}),
      kind: "lead",
    });
  }, [isSignedIn, userId]);

  useEffect(() => {
    if (!isSignedIn || !userId || subscription.loading) return;
    const profileIds =
      effectiveSubscription.maxProfiles >= 1
        ? effectiveSubscription.profiles.map((p) => p.id)
        : [];
    const migrationKey = `${userId}:${profileIds.join(",")}`;
    if (migratedKeyRef.current === migrationKey) return;
    migratedKeyRef.current = migrationKey;
    void migrateAllProfilesOnSignIn({ userId, getToken }, profileIds);
  }, [
    isSignedIn,
    userId,
    getToken,
    effectiveSubscription.loading,
    effectiveSubscription.maxProfiles,
    effectiveSubscription.profiles,
  ]);

  return (
    <AppShell
      subscription={effectiveSubscription}
      getToken={getToken}
      userId={userId}
      isSignedIn={Boolean(isSignedIn)}
    />
  );
}

export default function App() {
  if (isClerkEnabled()) {
    return <AuthedApp />;
  }
  return <AppShell subscription={FREE_SUBSCRIPTION} />;
}
