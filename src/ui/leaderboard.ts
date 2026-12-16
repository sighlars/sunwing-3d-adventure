import {
  LeaderboardClient,
  OFFLINE_ERROR_MESSAGE,
  generateFunCallsign,
  isBrowserOffline,
  type LeaderboardEntry,
  type LeaderboardSnapshot,
  type LeaderboardSort,
  type PlayerProfile,
  type RealtimeLeaderboardEvent,
  type ServiceErrorCode,
  type SubmitRunResponse,
} from "../net/leaderboardClient";
import {
  enqueueOfflineProgress,
  enqueueOfflineRun,
  flushOfflineQueue,
  loadOfflineQueue,
  type StorageLike,
} from "../net/offlineQueue";
import type { GameMode, RunSummary } from "../game/types";

function isServiceErrorCode(code: string | undefined): code is ServiceErrorCode {
  return (
    code === "OFFLINE" ||
    code === "DB_NOT_CONFIGURED" ||
    code === "DB_UNAVAILABLE" ||
    code === "NETWORK_ERROR"
  );
}

export interface LeaderboardUiCallbacks {
  onPlayerUpdated: (player: PlayerProfile) => void;
  onStartFlight: (mode: GameMode) => void;
  onRouteChanged: (isLeaderboardOpen: boolean) => void;
}

function formatTimeSec(sec: number | null): string {
  if (sec === null || !Number.isFinite(sec)) return "—";
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, "0")}`;
}

/**
 * Manages the frictionless device-synced Callsign UX, real-time `/leaderboard` page,
 * and post-game leaderboard standing prompt. All dynamic strings use safe `textContent`.
 */
export class LeaderboardUiController {
  private readonly client = new LeaderboardClient();
  private player: PlayerProfile | null = null;
  private activeSort: LeaderboardSort = "score";
  private boards: Record<LeaderboardSort, LeaderboardSnapshot | null> = {
    score: null,
    speed: null,
  };
  private isLeaderboardOpen = false;
  private isCallsignModalOpen = false;
  private isOfflineModalOpen = false;
  private pendingStartMode: GameMode | null = null;
  private pendingOfflineMode: GameMode | null = null;
  private pendingOfflineDraft = "";
  private pendingOutcomeSummary: RunSummary | null = null;
  private lastFlashedPilot = "";
  private flashTimer: number | null = null;
  private liveBannerTimer: number | null = null;
  private checkDebounceTimer: number | null = null;
  private isConnected = false;
  private boardError: string | null = null;
  private boardErrorCode: ServiceErrorCode | null = null;
  private lastLiveSyncedScore = 0;
  private lastLiveSyncedRelays = 0;
  private lastLiveSyncAt = 0;
  private liveSyncInFlight = false;
  private flushingOfflineQueue = false;
  private syncToastTimer: number | null = null;

  // Title controls
  private readonly btnTitleCallsign: HTMLButtonElement;
  private readonly titleCallsignLabel: HTMLElement;
  private readonly btnOpenLeaderboard: HTMLButtonElement;
  private readonly titleCallsignRow: HTMLElement;
  private readonly titleCallsignInput: HTMLInputElement;
  private readonly btnTitleRandom: HTMLButtonElement;
  private readonly titleCallsignStatus: HTMLElement;
  private readonly titleCallsignSuggestions: HTMLElement;

  // Callsign modal
  private readonly callsignModal: HTMLElement;
  private readonly callsignModalTitle: HTMLElement;
  private readonly callsignModalSub: HTMLElement;
  private readonly callsignForm: HTMLFormElement;
  private readonly callsignInput: HTMLInputElement;
  private readonly btnCallsignRandom: HTMLButtonElement;
  private readonly callsignStatus: HTMLElement;
  private readonly callsignSuggestions: HTMLElement;
  private readonly btnCallsignSubmit: HTMLButtonElement;
  private readonly btnCallsignCancel: HTMLButtonElement;

  // Offline / unreachable choice modal
  private readonly offlinePlayModal: HTMLElement;
  private readonly offlinePlayTitle: HTMLElement;
  private readonly offlinePlayBody: HTMLElement;
  private readonly offlinePlayStatus: HTMLElement;
  private readonly btnOfflineProceed: HTMLButtonElement;
  private readonly btnOfflineRetry: HTMLButtonElement;
  private readonly btnOfflineCancel: HTMLButtonElement;

  // Leaderboard page
  private readonly btnLbBack: HTMLButtonElement;
  private readonly btnLbPlay: HTMLButtonElement;
  private readonly lbMetaLine: HTMLElement;
  private readonly lbLiveFeed: HTMLElement;
  private readonly tabScore: HTMLButtonElement;
  private readonly tabSpeed: HTMLButtonElement;
  private readonly lbPodium: HTMLElement;
  private readonly lbTableBody: HTMLElement;
  private readonly lbEmptyState: HTMLElement;
  private readonly lbSelfName: HTMLElement;
  private readonly lbSelfMeta: HTMLElement;
  private readonly btnLbEditCallsign: HTMLButtonElement;

  // Outcome modal leaderboard prompt
  private readonly outcomeRankStrip: HTMLElement;
  private readonly outcomeRankText: HTMLElement;
  private readonly outcomeQuickClaim: HTMLElement;
  private readonly outcomeClaimInput: HTMLInputElement;
  private readonly btnOutcomeClaimSave: HTMLButtonElement;
  private readonly outcomeClaimStatus: HTMLElement;
  private readonly btnOutcomeLeaderboard: HTMLButtonElement;

  constructor(private readonly callbacks: LeaderboardUiCallbacks) {
    const byId = <T extends HTMLElement>(id: string): T => {
      const el = document.getElementById(id);
      if (!el) throw new Error(`Missing leaderboard UI element #${id}`);
      return el as T;
    };

    this.btnTitleCallsign = byId<HTMLButtonElement>("btn-title-callsign");
    this.titleCallsignLabel = byId("title-callsign-label");
    this.btnOpenLeaderboard = byId<HTMLButtonElement>("btn-open-leaderboard");
    this.titleCallsignRow = byId("title-callsign-row");
    this.titleCallsignInput = byId<HTMLInputElement>("title-callsign-input");
    this.btnTitleRandom = byId<HTMLButtonElement>("btn-title-random");
    this.titleCallsignStatus = byId("title-callsign-status");
    this.titleCallsignSuggestions = byId("title-callsign-suggestions");

    this.callsignModal = byId("callsign-modal");
    this.callsignModalTitle = byId("callsign-modal-title");
    this.callsignModalSub = byId("callsign-modal-sub");
    this.callsignForm = byId<HTMLFormElement>("callsign-form");
    this.callsignInput = byId<HTMLInputElement>("callsign-input");
    this.btnCallsignRandom = byId<HTMLButtonElement>("btn-callsign-random");
    this.callsignStatus = byId("callsign-status");
    this.callsignSuggestions = byId("callsign-suggestions");
    this.btnCallsignSubmit = byId<HTMLButtonElement>("btn-callsign-submit");
    this.btnCallsignCancel = byId<HTMLButtonElement>("btn-callsign-cancel");

    this.ensureOfflinePlayModalDom();
    this.offlinePlayModal = byId("offline-play-modal");
    this.offlinePlayTitle = byId("offline-play-title");
    this.offlinePlayBody = byId("offline-play-body");
    this.offlinePlayStatus = byId("offline-play-status");
    this.btnOfflineProceed = byId<HTMLButtonElement>("btn-offline-proceed");
    this.btnOfflineRetry = byId<HTMLButtonElement>("btn-offline-retry");
    this.btnOfflineCancel = byId<HTMLButtonElement>("btn-offline-cancel");

    this.btnLbBack = byId<HTMLButtonElement>("btn-lb-back");
    this.btnLbPlay = byId<HTMLButtonElement>("btn-lb-play");
    this.lbMetaLine = byId("lb-meta-line");
    this.lbLiveFeed = byId("lb-live-feed");
    this.tabScore = byId<HTMLButtonElement>("tab-lb-score");
    this.tabSpeed = byId<HTMLButtonElement>("tab-lb-speed");
    this.lbPodium = byId("lb-podium");
    this.lbTableBody = byId("lb-table-body");
    this.lbEmptyState = byId("lb-empty-state");
    this.lbSelfName = byId("lb-self-name");
    this.lbSelfMeta = byId("lb-self-meta");
    this.btnLbEditCallsign = byId<HTMLButtonElement>("btn-lb-edit-callsign");

    this.outcomeRankStrip = byId("outcome-rank-strip");
    this.outcomeRankText = byId("outcome-rank-text");
    this.outcomeQuickClaim = byId("outcome-quick-claim");
    this.outcomeClaimInput = byId<HTMLInputElement>("outcome-claim-input");
    this.btnOutcomeClaimSave = byId<HTMLButtonElement>("btn-outcome-claim-save");
    this.outcomeClaimStatus = byId("outcome-claim-status");
    this.btnOutcomeLeaderboard = byId<HTMLButtonElement>("btn-outcome-leaderboard");

    this.wireEvents();
  }

  private ensureOfflinePlayModalDom(): void {
    if (document.getElementById("offline-play-modal")) return;

    const scrim = document.createElement("div");
    scrim.id = "offline-play-modal";
    scrim.className = "modal-scrim offline-modal-scrim";
    scrim.setAttribute("role", "dialog");
    scrim.setAttribute("aria-modal", "true");
    scrim.setAttribute("aria-labelledby", "offline-play-title");

    const card = document.createElement("div");
    card.className = "modal-card offline-play-card";

    const header = document.createElement("div");
    header.className = "modal-header";

    const title = document.createElement("h2");
    title.id = "offline-play-title";
    title.className = "modal-title is-warning";
    title.textContent = "You're Offline";

    const body = document.createElement("p");
    body.id = "offline-play-body";
    body.className = "modal-subtitle";
    body.textContent =
      "Check your internet connection to save scores to the global leaderboard, or continue playing offline — your game won't be saved or appear on the leaderboard.";

    header.append(title, body);

    const status = document.createElement("div");
    status.id = "offline-play-status";
    status.className = "callsign-status";
    status.setAttribute("aria-live", "polite");

    const actions = document.createElement("div");
    actions.className = "modal-actions";

    const btnProceed = document.createElement("button");
    btnProceed.id = "btn-offline-proceed";
    btnProceed.type = "button";
    btnProceed.className = "btn-primary";
    btnProceed.textContent = "Play Offline";

    const btnRetry = document.createElement("button");
    btnRetry.id = "btn-offline-retry";
    btnRetry.type = "button";
    btnRetry.className = "btn-secondary";
    btnRetry.textContent = "Check Connection";

    const btnCancel = document.createElement("button");
    btnCancel.id = "btn-offline-cancel";
    btnCancel.type = "button";
    btnCancel.className = "btn-secondary";
    btnCancel.textContent = "Cancel";

    actions.append(btnProceed, btnRetry, btnCancel);
    card.append(header, status, actions);
    scrim.appendChild(card);

    const host = document.getElementById("app-viewport") ?? document.body;
    host.appendChild(scrim);
  }

  public getPlayer(): PlayerProfile | null {
    return this.player;
  }

  public isBlockingGameHotkeys(): boolean {
    return (
      this.isLeaderboardOpen ||
      this.isCallsignModalOpen ||
      this.isOfflineModalOpen ||
      document.activeElement instanceof HTMLInputElement
    );
  }

  public async init(): Promise<void> {
    // Sync initial URL route (`/leaderboard`)
    if (window.location.pathname.replace(/\/+$/, "") === "/leaderboard") {
      this.openLeaderboard(false);
    }

    // Load synced device profile from Turso; if DB is reachable & profile isn't found, restore cached username
    const meRes = await this.client.fetchMeResult();
    if (meRes.ok) {
      if (meRes.player) {
        this.applyPlayer(meRes.player);
      } else {
        const cached = this.client.getCachedUsername();
        if (cached) {
          const restored = await this.client.claimUsername(cached);
          if (restored.ok && restored.player) {
            this.applyPlayer(restored.player);
          } else {
            this.syncTitleCallsignUi();
          }
        } else {
          this.syncTitleCallsignUi();
        }
      }
      // Flush any Quest scores earned while offline right away
      await this.flushPendingOfflineScores(true);
    } else {
      this.boardError = meRes.error;
      this.boardErrorCode = meRes.code;
      this.syncTitleCallsignUi();
    }

    // Load initial leaderboard snapshots & subscribe to live updates
    const [scoreRes, speedRes] = await Promise.all([
      this.client.fetchLeaderboardResult("score"),
      this.client.fetchLeaderboardResult("speed"),
    ]);

    if (scoreRes.ok) {
      this.boards.score = scoreRes.snapshot;
    } else {
      this.boards.score = null;
    }
    if (speedRes.ok) {
      this.boards.speed = speedRes.snapshot;
    } else {
      this.boards.speed = null;
    }

    const activeRes = this.activeSort === "speed" ? speedRes : scoreRes;
    if (activeRes.ok) {
      this.boardError = null;
      this.boardErrorCode = null;
    } else {
      this.boardError = activeRes.error;
      this.boardErrorCode = activeRes.code;
    }
    this.renderLeaderboard();

    this.client.connectRealtime(
      (ev) => this.handleRealtimeEvent(ev),
      (connected) => {
        this.isConnected = connected;
        this.updateLeaderboardMeta();
      },
      (code, error) => {
        this.boards.score = null;
        this.boards.speed = null;
        this.boardErrorCode = code;
        this.boardError = error;
        this.renderLeaderboard();
      }
    );
  }

  /**
   * Called before launching a flight from Title Screen or Leaderboard:
   * - If offline (for Quest mode): never blocks — opens clear Offline Play choice modal explaining
   *   that scores won't be saved or appear on the leaderboard, with Play Offline & Check Connection.
   * - If player already has a synced callsign & online -> starts immediately (zero friction!).
   * - If player typed a callsign in the inline Title input -> claims it silently and launches!
   * - If claim fails due to offline/server/DB error -> opens Offline/Unranked choice modal so play is never blocked.
   */
  public async ensureCallsignAndLaunch(mode: GameMode): Promise<void> {
    if (mode === "freeflight") {
      const draft = this.titleCallsignInput.value.trim();
      if (!this.player && draft.length >= 2 && !isBrowserOffline()) {
        void this.client.claimUsername(draft).then((res) => {
          if (res.ok && res.player) {
            this.applyPlayer(res.player);
          }
        });
      }
      this.closeLeaderboard(true);
      this.callbacks.onStartFlight(mode);
      return;
    }

    const inlineDraft = this.titleCallsignInput.value.trim();

    // Immediately offer optional offline play when disconnected — never block or hang!
    if (isBrowserOffline()) {
      this.boardErrorCode = "OFFLINE";
      this.boardError = OFFLINE_ERROR_MESSAGE;
      this.openOfflinePlayModal(mode, "OFFLINE", OFFLINE_ERROR_MESSAGE, inlineDraft);
      return;
    }

    if (this.player) {
      this.closeLeaderboard(true);
      this.callbacks.onStartFlight(mode);
      return;
    }

    if (inlineDraft.length > 0) {
      const res = await this.client.claimUsername(inlineDraft);
      if (res.ok && res.player) {
        this.boardError = null;
        this.boardErrorCode = null;
        this.applyPlayer(res.player);
        this.closeLeaderboard(true);
        this.callbacks.onStartFlight(mode);
        return;
      }
      if (isServiceErrorCode(res.code)) {
        this.boardErrorCode = res.code;
        this.boardError = res.error || "Can't connect to the leaderboard server right now.";
        this.openOfflinePlayModal(mode, res.code, this.boardError, inlineDraft);
        return;
      }
      this.renderStatus(
        this.titleCallsignStatus,
        this.titleCallsignSuggestions,
        res.error || "Pick another username.",
        true,
        res.suggestions,
        (picked) => {
          this.titleCallsignInput.value = picked;
          this.scheduleAvailabilityCheck(
            picked,
            this.titleCallsignStatus,
            this.titleCallsignSuggestions,
            this.titleCallsignInput
          );
        }
      );
      this.titleCallsignInput.focus();
      return;
    }

    if (this.boardError && this.boardErrorCode) {
      this.openOfflinePlayModal(mode, this.boardErrorCode, this.boardError, "");
      return;
    }

    // Prompt gently with the Callsign modal so every quest player gets on the live leaderboard!
    this.openCallsignModal(mode);
  }

  public resetLiveSyncState(): void {
    this.lastLiveSyncedScore = 0;
    this.lastLiveSyncedRelays = 0;
    this.lastLiveSyncAt = 0;
  }

  private getQueueStorage(): StorageLike | null {
    try {
      return window.localStorage;
    } catch {
      return null;
    }
  }

  private getPendingOfflineCount(): number {
    return loadOfflineQueue(this.getQueueStorage()).length;
  }

  private showSyncToast(message: string): void {
    const toast = document.getElementById("pwa-offline-toast");
    if (!toast || isBrowserOffline()) return;
    toast.dataset.syncToast = "1";
    toast.textContent = message;
    toast.classList.add("is-visible");
    if (this.syncToastTimer !== null) {
      window.clearTimeout(this.syncToastTimer);
    }
    this.syncToastTimer = window.setTimeout(() => {
      delete toast.dataset.syncToast;
      if (!isBrowserOffline()) {
        toast.classList.remove("is-visible");
      }
    }, 4500);
  }

  public async flushPendingOfflineScores(showToast = true): Promise<number> {
    if (this.flushingOfflineQueue || isBrowserOffline()) return 0;
    const storage = this.getQueueStorage();
    if (loadOfflineQueue(storage).length === 0) return 0;

    this.flushingOfflineQueue = true;
    try {
      const result = await flushOfflineQueue(storage, {
        claimUsername: (u) => this.client.claimUsername(u),
        submitRun: (s, u) => this.client.submitRun(s, u),
        syncProgress: (p, u) => this.client.syncProgress(p, u),
        getFallbackUsername: () =>
          this.player?.username ||
          this.client.getCachedUsername() ||
          this.titleCallsignInput.value.trim() ||
          null,
      });

      if (result.latestPlayer) {
        this.applyPlayer(result.latestPlayer);
      }

      if (result.syncedCount > 0) {
        this.boardError = null;
        this.boardErrorCode = null;
        if (result.lastRunResult && this.pendingOutcomeSummary) {
          this.applyRunSubmitResult(result.lastRunResult);
        } else {
          void this.refreshActiveBoard();
        }
        if (showToast) {
          const label = result.syncedCount === 1 ? "offline score" : "offline scores";
          this.showSyncToast(
            `Back online · Synced ${result.syncedCount} ${label} to the global leaderboard`
          );
        }
      } else if (result.usernameConflict && showToast) {
        this.showSyncToast(
          `Offline scores saved · "${result.usernameConflict}" is taken — edit username to sync`
        );
      } else if (result.needsUsername && showToast) {
        this.showSyncToast("Offline scores saved · Set a username to sync to the leaderboard");
      }

      this.renderSelfFooter();
      return result.syncedCount;
    } finally {
      this.flushingOfflineQueue = false;
    }
  }

  /**
   * Syncs live in-flight Quest progress to Turso so active players appear on the global
   * leaderboard immediately and never lose their score if they pause, restart, or exit early.
   * When offline or unreachable, queues the high-watermark progress locally to sync later.
   */
  public syncLiveProgress(
    progress: {
      score: number;
      mode: GameMode;
      relaysClaimed: number;
      maxCombo: number;
    },
    options?: { force?: boolean; keepalive?: boolean }
  ): void {
    if (progress.mode !== "quest") return;
    const roundedScore = Math.round(progress.score);
    if (roundedScore <= 0) return;

    const knownUsername =
      this.player?.username ||
      this.client.getCachedUsername() ||
      this.titleCallsignInput.value.trim();

    if (isBrowserOffline()) {
      enqueueOfflineProgress(
        this.getQueueStorage(),
        {
          score: roundedScore,
          mode: progress.mode,
          relaysClaimed: progress.relaysClaimed,
          maxCombo: progress.maxCombo,
        },
        knownUsername || undefined
      );
      return;
    }

    if (knownUsername.length < 2) {
      if (options?.force) {
        enqueueOfflineProgress(
          this.getQueueStorage(),
          {
            score: roundedScore,
            mode: progress.mode,
            relaysClaimed: progress.relaysClaimed,
            maxCombo: progress.maxCombo,
          },
          undefined
        );
      }
      return;
    }

    const hasImprovement =
      roundedScore > this.lastLiveSyncedScore ||
      progress.relaysClaimed > this.lastLiveSyncedRelays;
    if (!hasImprovement) return;

    const now = Date.now();
    if (!options?.force) {
      if (this.liveSyncInFlight || now - this.lastLiveSyncAt < 3500) return;
    }

    const prevScore = this.lastLiveSyncedScore;
    const prevRelays = this.lastLiveSyncedRelays;
    this.lastLiveSyncedScore = Math.max(this.lastLiveSyncedScore, roundedScore);
    this.lastLiveSyncedRelays = Math.max(this.lastLiveSyncedRelays, progress.relaysClaimed);
    this.lastLiveSyncAt = now;
    this.liveSyncInFlight = true;

    void this.client
      .syncProgress(
        {
          score: roundedScore,
          mode: progress.mode,
          relaysClaimed: progress.relaysClaimed,
          maxCombo: progress.maxCombo,
        },
        knownUsername,
        { keepalive: options?.keepalive }
      )
      .then((res) => {
        if (res.ok && res.player) {
          this.applyPlayer(res.player);
        } else if (!res.ok) {
          if (isServiceErrorCode(res.code)) {
            enqueueOfflineProgress(
              this.getQueueStorage(),
              {
                score: roundedScore,
                mode: progress.mode,
                relaysClaimed: progress.relaysClaimed,
                maxCombo: progress.maxCombo,
              },
              knownUsername
            );
          }
          // Allow the next checkpoint to retry if this network call failed
          if (this.lastLiveSyncedScore === roundedScore) {
            this.lastLiveSyncedScore = prevScore;
            this.lastLiveSyncedRelays = prevRelays;
          }
        }
      })
      .finally(() => {
        this.liveSyncInFlight = false;
      });
  }

  /**
   * Submits completed run to Turso and populates the post-game leaderboard prompt.
   * When offline or unable to reach the server, queues Quest runs locally for automatic sync.
   */
  public async handleRunFinished(summary: RunSummary): Promise<void> {
    this.pendingOutcomeSummary = summary;
    this.outcomeClaimStatus.textContent = "";

    let knownUsername = this.player?.username || this.client.getCachedUsername() || "";
    const inlineDraft = this.titleCallsignInput.value.trim();

    if (summary.mode === "quest" && isBrowserOffline()) {
      const tagName = knownUsername || (inlineDraft.length >= 2 ? inlineDraft : "");
      if (tagName) this.client.setCachedUsername(tagName);
      const queued = enqueueOfflineRun(this.getQueueStorage(), summary, tagName || undefined);
      this.outcomeQuickClaim.classList.remove("is-visible");
      this.outcomeRankStrip.classList.add("is-visible");
      this.outcomeRankText.textContent = tagName
        ? `Saved offline (${queued.length} queued) — will auto-sync to the leaderboard once you reconnect.`
        : `Saved offline (${queued.length} queued) — set a username once online to sync to the leaderboard.`;
      this.renderSelfFooter();
      return;
    }

    if (!knownUsername && inlineDraft.length >= 2) {
      const claimed = await this.client.claimUsername(inlineDraft);
      if (claimed.ok && claimed.player) {
        this.applyPlayer(claimed.player);
        knownUsername = claimed.player.username;
      } else if (isServiceErrorCode(claimed.code)) {
        this.boardErrorCode = claimed.code;
        this.boardError = claimed.error || "Global leaderboard is currently unavailable.";
        if (summary.mode === "quest") {
          this.client.setCachedUsername(inlineDraft);
          const queued = enqueueOfflineRun(this.getQueueStorage(), summary, inlineDraft);
          this.outcomeQuickClaim.classList.remove("is-visible");
          this.outcomeRankStrip.classList.add("is-visible");
          this.outcomeRankText.textContent = `Saved to offline queue (${queued.length} queued) — will auto-sync when the leaderboard reconnects.`;
          this.renderSelfFooter();
          return;
        }
      }
    }

    if (!knownUsername) {
      this.outcomeRankStrip.classList.add("is-visible");
      if (this.boardError) {
        this.outcomeQuickClaim.classList.remove("is-visible");
        if (summary.mode === "quest") {
          const queued = enqueueOfflineRun(this.getQueueStorage(), summary, undefined);
          this.outcomeRankText.textContent = `Saved to offline queue (${queued.length} queued) — set a username once reconnected to sync.`;
          this.renderSelfFooter();
        } else {
          this.outcomeRankText.textContent = `Score not posted — ${this.boardError}`;
        }
      } else {
        this.outcomeRankText.textContent = "Enter a username to post this score to the live leaderboard.";
        this.outcomeQuickClaim.classList.add("is-visible");
        this.outcomeClaimInput.value = inlineDraft;
      }
      return;
    }

    this.outcomeQuickClaim.classList.remove("is-visible");
    this.outcomeRankStrip.classList.add("is-visible");
    this.outcomeRankText.textContent = "Syncing flight score to global leaderboard...";

    let result = await this.client.submitRun(summary, knownUsername);

    // If the player row was missing on the database, transparently re-claim & retry once
    if (!result.ok && result.code === "NO_PLAYER") {
      const reclaimed = await this.client.claimUsername(knownUsername);
      if (reclaimed.ok && reclaimed.player) {
        this.applyPlayer(reclaimed.player);
        result = await this.client.submitRun(summary, reclaimed.player.username);
      }
    }

    if (!result.ok && isServiceErrorCode(result.code) && summary.mode === "quest") {
      this.boardErrorCode = result.code;
      this.boardError = result.error || "Global leaderboard is temporarily unavailable.";
      const queued = enqueueOfflineRun(this.getQueueStorage(), summary, knownUsername);
      this.outcomeRankText.textContent = `Saved to offline queue (${queued.length} queued) — will auto-sync to the leaderboard once reconnected.`;
      this.renderSelfFooter();
      return;
    }

    this.applyRunSubmitResult(result);
    if (result.ok) {
      void this.flushPendingOfflineScores(false);
    }
  }

  public openLeaderboard(pushHistory = true): void {
    this.isLeaderboardOpen = true;
    document.body.dataset.view = "leaderboard";
    if (pushHistory && window.location.pathname !== "/leaderboard") {
      try {
        window.history.pushState({ view: "leaderboard" }, "", "/leaderboard");
      } catch {
        // Ignore restricted history
      }
    }
    this.callbacks.onRouteChanged(true);
    this.renderLeaderboard();
    void this.refreshActiveBoard();
  }

  public closeLeaderboard(pushHistory = true): void {
    if (!this.isLeaderboardOpen) return;
    this.isLeaderboardOpen = false;
    delete document.body.dataset.view;
    if (pushHistory && window.location.pathname === "/leaderboard") {
      try {
        window.history.pushState({ view: "home" }, "", "/");
      } catch {
        // Ignore restricted history
      }
    }
    this.callbacks.onRouteChanged(false);
  }

  public openCallsignModal(launchModeAfterClaim: GameMode | null = null): void {
    this.pendingStartMode = launchModeAfterClaim;
    this.isCallsignModalOpen = true;
    this.callsignModal.classList.add("is-open");

    const isEditing = Boolean(this.player);
    this.callsignModalTitle.textContent = isEditing ? "Change Username" : "Choose Your Username";
    this.callsignModalSub.textContent = isEditing
      ? "Your new username updates immediately on the live leaderboard."
      : "Synced automatically to this device — no signup needed.";
    this.btnCallsignSubmit.textContent = launchModeAfterClaim
      ? "Save & Play"
      : "Save Username";

    this.callsignInput.value = this.player?.username ?? this.titleCallsignInput.value.trim();
    this.callsignStatus.textContent = "";
    this.callsignStatus.className = "callsign-status";
    this.callsignSuggestions.textContent = "";

    if (launchModeAfterClaim && this.boardError) {
      this.renderServiceErrorWithPlayAction(
        this.callsignStatus,
        this.callsignSuggestions,
        this.boardError,
        launchModeAfterClaim
      );
    }

    window.setTimeout(() => {
      this.callsignInput.focus();
      this.callsignInput.select();
    }, 30);
  }

  public closeCallsignModal(): void {
    this.isCallsignModalOpen = false;
    this.pendingStartMode = null;
    this.callsignModal.classList.remove("is-open");
  }

  public openOfflinePlayModal(
    mode: GameMode,
    code: ServiceErrorCode,
    detail: string,
    draftUsername = ""
  ): void {
    this.closeCallsignModal();
    this.pendingOfflineMode = mode;
    this.pendingOfflineDraft = draftUsername;
    this.isOfflineModalOpen = true;
    this.offlinePlayStatus.textContent = "";
    this.offlinePlayStatus.className = "callsign-status";

    if (code === "OFFLINE") {
      this.offlinePlayTitle.textContent = "You're Offline";
      this.offlinePlayBody.textContent =
        "You're currently offline. You can play right now — your Quest scores will be saved in an offline queue on this device and automatically synced to the global leaderboard once you reconnect.";
      this.btnOfflineProceed.textContent = "Play Offline";
    } else if (code === "DB_NOT_CONFIGURED") {
      this.offlinePlayTitle.textContent = "Leaderboard Not Connected";
      this.offlinePlayBody.textContent = `${detail} You can still play right now — your Quest scores will be saved locally and synced once the leaderboard connects.`;
      this.btnOfflineProceed.textContent = "Play Offline";
    } else {
      this.offlinePlayTitle.textContent = "Leaderboard Unreachable";
      this.offlinePlayBody.textContent = `${detail} You can play right now — your Quest scores will be saved in an offline queue and automatically synced once the server reconnects.`;
      this.btnOfflineProceed.textContent = "Play Offline";
    }

    this.offlinePlayModal.classList.add("is-open");
  }

  public closeOfflinePlayModal(): void {
    this.isOfflineModalOpen = false;
    this.pendingOfflineMode = null;
    this.pendingOfflineDraft = "";
    this.offlinePlayModal.classList.remove("is-open");
  }

  private async syncProfileAndBoardsOnReconnect(): Promise<void> {
    const meRes = await this.client.fetchMeResult();
    if (meRes.ok) {
      if (meRes.player) {
        this.applyPlayer(meRes.player);
      } else {
        const cached = this.client.getCachedUsername();
        if (cached) {
          const restored = await this.client.claimUsername(cached);
          if (restored.ok && restored.player) {
            this.applyPlayer(restored.player);
          }
        }
      }
      await this.flushPendingOfflineScores(true);
    }
    await this.refreshActiveBoard();
  }

  private wireEvents(): void {
    window.addEventListener("offline", () => {
      this.boards.score = null;
      this.boards.speed = null;
      this.boardErrorCode = "OFFLINE";
      this.boardError = OFFLINE_ERROR_MESSAGE;
      this.renderLeaderboard();
    });

    window.addEventListener("online", () => {
      void this.syncProfileAndBoardsOnReconnect();
    });

    window.addEventListener("popstate", () => {
      const isLb = window.location.pathname.replace(/\/+$/, "") === "/leaderboard";
      if (isLb) {
        this.openLeaderboard(false);
      } else {
        this.closeLeaderboard(false);
      }
    });

    window.addEventListener("keydown", (ev) => {
      if (ev.code === "Escape") {
        if (this.isOfflineModalOpen) {
          ev.preventDefault();
          this.closeOfflinePlayModal();
        } else if (this.isCallsignModalOpen) {
          ev.preventDefault();
          this.closeCallsignModal();
        } else if (this.isLeaderboardOpen) {
          ev.preventDefault();
          this.closeLeaderboard(true);
        }
      }
    });

    this.btnOfflineProceed.addEventListener("click", () => {
      const mode = this.pendingOfflineMode ?? "quest";
      const draft = (this.pendingOfflineDraft || this.titleCallsignInput.value).trim();
      if (draft.length >= 2) {
        this.client.setCachedUsername(draft);
      }
      this.closeOfflinePlayModal();
      this.closeLeaderboard(true);
      this.callbacks.onStartFlight(mode);
    });

    this.btnOfflineCancel.addEventListener("click", () => {
      this.closeOfflinePlayModal();
    });

    this.offlinePlayModal.addEventListener("click", (ev) => {
      if (ev.target === this.offlinePlayModal) {
        this.closeOfflinePlayModal();
      }
    });

    this.btnOfflineRetry.addEventListener("click", async () => {
      const mode = this.pendingOfflineMode ?? "quest";
      const draft = this.pendingOfflineDraft || this.titleCallsignInput.value.trim();

      if (isBrowserOffline()) {
        this.offlinePlayStatus.textContent = "Still offline — check Wi-Fi or mobile data, or tap Play Offline.";
        this.offlinePlayStatus.className = "callsign-status is-error";
        return;
      }

      this.btnOfflineRetry.disabled = true;
      this.offlinePlayStatus.textContent = "Checking connection...";
      this.offlinePlayStatus.className = "callsign-status";

      const meRes = await this.client.fetchMeResult();
      if (!meRes.ok) {
        this.btnOfflineRetry.disabled = false;
        this.boardErrorCode = meRes.code;
        this.boardError = meRes.error;
        this.offlinePlayStatus.textContent = meRes.error;
        this.offlinePlayStatus.className = "callsign-status is-error";
        this.renderLeaderboard();
        return;
      }

      this.boardError = null;
      this.boardErrorCode = null;
      if (meRes.player) {
        this.applyPlayer(meRes.player);
        await this.flushPendingOfflineScores(true);
        this.btnOfflineRetry.disabled = false;
        this.closeOfflinePlayModal();
        void this.refreshActiveBoard();
        this.closeLeaderboard(true);
        this.callbacks.onStartFlight(mode);
        return;
      }

      if (draft.length >= 2) {
        const claimRes = await this.client.claimUsername(draft);
        this.btnOfflineRetry.disabled = false;
        if (claimRes.ok && claimRes.player) {
          this.applyPlayer(claimRes.player);
          await this.flushPendingOfflineScores(true);
          this.closeOfflinePlayModal();
          void this.refreshActiveBoard();
          this.closeLeaderboard(true);
          this.callbacks.onStartFlight(mode);
          return;
        }
        this.offlinePlayStatus.textContent = claimRes.error || "Connected! Pick another username.";
        this.offlinePlayStatus.className = "callsign-status is-error";
        if (!isServiceErrorCode(claimRes.code)) {
          this.closeOfflinePlayModal();
          this.openCallsignModal(mode);
          this.callsignInput.value = draft;
          this.renderStatus(
            this.callsignStatus,
            this.callsignSuggestions,
            claimRes.error || "Pick another username.",
            true,
            claimRes.suggestions,
            (picked) => {
              this.callsignInput.value = picked;
              this.scheduleAvailabilityCheck(
                picked,
                this.callsignStatus,
                this.callsignSuggestions,
                this.callsignInput
              );
            }
          );
        }
        return;
      }

      this.btnOfflineRetry.disabled = false;
      this.closeOfflinePlayModal();
      void this.refreshActiveBoard();
      this.openCallsignModal(mode);
    });

    this.btnOpenLeaderboard.addEventListener("click", (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.openLeaderboard(true);
    });

    this.btnTitleCallsign.addEventListener("click", (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.openCallsignModal(null);
    });

    this.btnTitleRandom.addEventListener("click", () => {
      const pick = generateFunCallsign();
      this.titleCallsignInput.value = pick;
      this.scheduleAvailabilityCheck(
        pick,
        this.titleCallsignStatus,
        this.titleCallsignSuggestions,
        this.titleCallsignInput
      );
      this.titleCallsignInput.focus();
    });

    this.titleCallsignInput.addEventListener("input", () => {
      this.scheduleAvailabilityCheck(
        this.titleCallsignInput.value,
        this.titleCallsignStatus,
        this.titleCallsignSuggestions,
        this.titleCallsignInput
      );
    });

    this.titleCallsignInput.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") {
        ev.preventDefault();
        void this.ensureCallsignAndLaunch("quest");
      }
    });

    // Callsign Modal events
    this.btnCallsignRandom.addEventListener("click", () => {
      const pick = generateFunCallsign();
      this.callsignInput.value = pick;
      this.scheduleAvailabilityCheck(
        pick,
        this.callsignStatus,
        this.callsignSuggestions,
        this.callsignInput
      );
      this.callsignInput.focus();
    });

    this.callsignInput.addEventListener("input", () => {
      this.scheduleAvailabilityCheck(
        this.callsignInput.value,
        this.callsignStatus,
        this.callsignSuggestions,
        this.callsignInput
      );
    });

    this.btnCallsignCancel.addEventListener("click", () => {
      this.closeCallsignModal();
    });

    this.callsignModal.addEventListener("click", (ev) => {
      if (ev.target === this.callsignModal) {
        this.closeCallsignModal();
      }
    });

    this.callsignForm.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const draft = this.callsignInput.value.trim();
      this.btnCallsignSubmit.disabled = true;
      const res = await this.client.claimUsername(draft);
      this.btnCallsignSubmit.disabled = false;

      if (!res.ok || !res.player) {
        if (isServiceErrorCode(res.code)) {
          this.boardErrorCode = res.code;
          this.boardError = res.error || "Can't connect to the leaderboard server right now.";
          if (this.pendingStartMode) {
            this.openOfflinePlayModal(this.pendingStartMode, res.code, this.boardError, draft);
            return;
          }
        }
        this.renderStatus(
          this.callsignStatus,
          this.callsignSuggestions,
          res.error || "Pick another username.",
          true,
          res.suggestions,
          (picked) => {
            this.callsignInput.value = picked;
            this.scheduleAvailabilityCheck(
              picked,
              this.callsignStatus,
              this.callsignSuggestions,
              this.callsignInput
            );
          }
        );
        return;
      }

      const launchMode = this.pendingStartMode;
      this.applyPlayer(res.player);
      this.closeCallsignModal();
      void this.flushPendingOfflineScores(true).then(() => this.refreshActiveBoard());

      if (launchMode) {
        this.closeLeaderboard(true);
        this.callbacks.onStartFlight(launchMode);
      }
    });

    // Leaderboard Page events
    this.btnLbBack.addEventListener("click", () => {
      this.closeLeaderboard(true);
    });

    this.btnLbPlay.addEventListener("click", () => {
      void this.ensureCallsignAndLaunch("quest");
    });

    this.btnLbEditCallsign.addEventListener("click", () => {
      this.openCallsignModal(null);
    });

    this.tabScore.addEventListener("click", () => {
      this.setSort("score");
    });

    this.tabSpeed.addEventListener("click", () => {
      this.setSort("speed");
    });

    // Post-game Outcome Modal leaderboard prompt & quick claim
    this.btnOutcomeLeaderboard.addEventListener("click", (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.openLeaderboard(true);
    });

    this.btnOutcomeClaimSave.addEventListener("click", async () => {
      const draft = this.outcomeClaimInput.value.trim();
      this.btnOutcomeClaimSave.disabled = true;
      const claimRes = await this.client.claimUsername(draft);
      if (!claimRes.ok || !claimRes.player) {
        this.btnOutcomeClaimSave.disabled = false;
        this.outcomeClaimStatus.textContent = claimRes.error || "Pick another username.";
        this.outcomeClaimStatus.className = "callsign-status is-error";
        return;
      }

      this.applyPlayer(claimRes.player);
      this.outcomeQuickClaim.classList.remove("is-visible");
      this.outcomeClaimStatus.textContent = "";
      this.btnOutcomeClaimSave.disabled = false;

      if (this.pendingOutcomeSummary) {
        this.outcomeRankText.textContent = "Posting your flight to the live leaderboard...";
        const submitRes = await this.client.submitRun(this.pendingOutcomeSummary);
        this.applyRunSubmitResult(submitRes);
      }
      void this.flushPendingOfflineScores(true);
    });
  }

  private setSort(sort: LeaderboardSort): void {
    if (this.activeSort === sort) return;
    this.activeSort = sort;
    document.getElementById("leaderboard-page")?.setAttribute("data-sort", sort);
    this.tabScore.classList.toggle("is-active", sort === "score");
    this.tabScore.setAttribute("aria-selected", sort === "score" ? "true" : "false");
    this.tabSpeed.classList.toggle("is-active", sort === "speed");
    this.tabSpeed.setAttribute("aria-selected", sort === "speed" ? "true" : "false");
    this.renderLeaderboard();
    void this.refreshActiveBoard();
  }

  private async refreshActiveBoard(): Promise<void> {
    const res = await this.client.fetchLeaderboardResult(this.activeSort);
    if (res.ok) {
      this.boardError = null;
      this.boardErrorCode = null;
      this.boards[this.activeSort] = res.snapshot;
      if (res.snapshot.viewer) {
        this.applyPlayer(res.snapshot.viewer);
      }
      this.renderLeaderboard();
    } else {
      this.boards[this.activeSort] = null;
      this.boardError = res.error;
      this.boardErrorCode = res.code;
      this.renderLeaderboard();
    }
  }

  private scheduleAvailabilityCheck(
    raw: string,
    statusEl: HTMLElement,
    suggestionsEl: HTMLElement,
    inputEl: HTMLInputElement
  ): void {
    if (this.checkDebounceTimer !== null) {
      window.clearTimeout(this.checkDebounceTimer);
    }
    const trimmed = raw.trim();
    if (!trimmed) {
      statusEl.textContent = "";
      statusEl.className = "callsign-status";
      suggestionsEl.textContent = "";
      return;
    }

    this.checkDebounceTimer = window.setTimeout(async () => {
      if (isBrowserOffline()) {
        this.renderServiceErrorWithPlayAction(
          statusEl,
          suggestionsEl,
          "You're offline — press Play to fly offline (your Quest scores will queue locally and auto-sync when online).",
          "quest"
        );
        return;
      }

      const res = await this.client.checkUsername(trimmed);
      if (inputEl.value.trim() !== trimmed) return;

      if (res.ok && res.available) {
        const msg = res.ownedBySelf ? "Your current username" : "Available";
        this.renderStatus(statusEl, suggestionsEl, msg, false);
      } else if (isServiceErrorCode(res.code)) {
        this.boardErrorCode = res.code;
        this.boardError = res.error || "Can't connect to the leaderboard server right now.";
        this.renderServiceErrorWithPlayAction(
          statusEl,
          suggestionsEl,
          this.boardError,
          "quest"
        );
      } else {
        this.renderStatus(
          statusEl,
          suggestionsEl,
          res.error || "Already taken",
          true,
          res.suggestions,
          (picked) => {
            inputEl.value = picked;
            this.scheduleAvailabilityCheck(picked, statusEl, suggestionsEl, inputEl);
          }
        );
      }
    }, 180);
  }

  private renderStatus(
    statusEl: HTMLElement,
    suggestionsEl: HTMLElement,
    message: string,
    isError: boolean,
    suggestions?: string[],
    onPick?: (name: string) => void
  ): void {
    statusEl.textContent = message;
    statusEl.className = `callsign-status ${isError ? "is-error" : "is-ok"}`;
    suggestionsEl.textContent = "";

    if (isError && suggestions && suggestions.length > 0 && onPick) {
      const label = document.createElement("span");
      label.className = "suggestion-label";
      label.textContent = "Try:";
      suggestionsEl.appendChild(label);

      for (const s of suggestions) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "suggestion-btn";
        btn.textContent = s;
        btn.addEventListener("click", () => onPick(s));
        suggestionsEl.appendChild(btn);
      }
    }
  }

  private renderServiceErrorWithPlayAction(
    statusEl: HTMLElement,
    suggestionsEl: HTMLElement,
    message: string,
    mode: GameMode
  ): void {
    statusEl.textContent = message;
    statusEl.className = "callsign-status is-error";
    suggestionsEl.textContent = "";

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "suggestion-btn";
    btn.textContent = "Play Unranked Anyway";
    btn.addEventListener("click", () => {
      this.closeCallsignModal();
      this.closeLeaderboard(true);
      this.callbacks.onStartFlight(mode);
    });
    suggestionsEl.appendChild(btn);
  }

  private applyPlayer(player: PlayerProfile): void {
    this.player = player;
    this.client.setCachedUsername(player.username);
    this.syncTitleCallsignUi();
    this.callbacks.onPlayerUpdated(player);
  }

  private syncTitleCallsignUi(): void {
    if (this.player) {
      this.titleCallsignLabel.textContent = this.player.username;
      this.btnTitleCallsign.setAttribute(
        "aria-label",
        `Username ${this.player.username}. Click to change.`
      );
      this.titleCallsignRow.classList.add("is-claimed");
    } else {
      this.titleCallsignLabel.textContent = "Set Username";
      this.btnTitleCallsign.setAttribute("aria-label", "Set your username");
      this.titleCallsignRow.classList.remove("is-claimed");
    }
    this.renderSelfFooter();
  }

  private applyRunSubmitResult(res: SubmitRunResponse): void {
    if (!res.ok || !res.player) {
      if (isServiceErrorCode(res.code)) {
        this.boardErrorCode = res.code;
        this.boardError = res.error || "Global leaderboard is temporarily unavailable.";
      }
      this.outcomeRankText.textContent = `Score not posted — ${res.error || "Global leaderboard is currently unavailable."}`;
      return;
    }

    this.boardError = null;
    this.boardErrorCode = null;

    this.applyPlayer(res.player);
    void this.refreshActiveBoard();
    const rankStr = res.rank ? `RANK #${res.rank}` : "RANKED";
    if (res.isNewBest && res.rank === 1) {
      this.outcomeRankText.textContent = `${rankStr} · NEW SKYWARD RECORD!`;
    } else if (res.isNewBest) {
      this.outcomeRankText.textContent = `${rankStr} ON LEADERBOARD · NEW PERSONAL BEST!`;
    } else if (res.pointsToNextRank && res.nextPilotName) {
      this.outcomeRankText.textContent = `${rankStr} · ${res.pointsToNextRank.toLocaleString()} PTS TO PASS ${res.nextPilotName}`;
    } else {
      this.outcomeRankText.textContent = `${rankStr} OF ${res.totalPilots ?? 1} PLAYERS`;
    }
  }

  private handleRealtimeEvent(ev: RealtimeLeaderboardEvent): void {
    const tagMine = (snap: LeaderboardSnapshot): LeaderboardSnapshot => {
      const myLower = this.player?.username.toLowerCase();
      return {
        ...snap,
        entries: snap.entries.map((entry) => ({
          ...entry,
          isMe: myLower ? entry.username.toLowerCase() === myLower : entry.isMe,
        })),
      };
    };

    this.boardError = null;
    this.boardErrorCode = null;
    this.boards.score = tagMine(ev.boards.score);
    this.boards.speed = tagMine(ev.boards.speed);

    // Sync viewer's latest rank if present on the board
    if (this.player) {
      const meEntry = this.boards.score.entries.find((e) => e.isMe);
      if (meEntry && meEntry.rank !== this.player.rank) {
        this.player = {
          ...this.player,
          rank: meEntry.rank,
          bestScore: Math.max(this.player.bestScore, meEntry.bestScore),
        };
        this.callbacks.onPlayerUpdated(this.player);
      }
    }

    if (ev.type === "leaderboard:update" && ev.pilot) {
      this.lastFlashedPilot = ev.pilot.toLowerCase();
      if (this.flashTimer !== null) window.clearTimeout(this.flashTimer);
      this.flashTimer = window.setTimeout(() => {
        this.lastFlashedPilot = "";
        this.renderLeaderboard();
      }, 2400);

      // Show a crisp, temporary inline live update line on the Leaderboard page
      if (ev.event === "run" && typeof ev.score === "number") {
        const rankPart = ev.rank ? ` (#${ev.rank})` : "";
        this.lbLiveFeed.textContent = `Live update · ${ev.pilot} posted ${ev.score.toLocaleString()}${rankPart}`;
        this.lbLiveFeed.classList.add("is-visible");
        if (this.liveBannerTimer !== null) window.clearTimeout(this.liveBannerTimer);
        this.liveBannerTimer = window.setTimeout(() => {
          this.lbLiveFeed.classList.remove("is-visible");
        }, 4200);
      }
    }

    this.renderLeaderboard();

    if (this.getPendingOfflineCount() > 0 && !this.flushingOfflineQueue) {
      void this.flushPendingOfflineScores(true);
    }
  }

  private updateLeaderboardMeta(): void {
    if (this.boardError) {
      if (this.boardErrorCode === "OFFLINE") {
        this.lbMetaLine.textContent = "Offline";
      } else if (this.boardErrorCode === "DB_NOT_CONFIGURED") {
        this.lbMetaLine.textContent = "Database Not Connected";
      } else {
        this.lbMetaLine.textContent = "Leaderboard Unavailable";
      }
      this.lbMetaLine.classList.add("is-error");
      return;
    }
    this.lbMetaLine.classList.remove("is-error");
    const snap = this.boards[this.activeSort];
    const count = snap?.totalPilots ?? 0;
    const playerWord = count === 1 ? "Player" : "Players";
    this.lbMetaLine.textContent = `${count} ${playerWord}`;
  }

  private renderSelfFooter(): void {
    const queuedCount = this.getPendingOfflineCount();
    const queuedSuffix =
      queuedCount > 0 ? ` · ${queuedCount} Queued to Sync` : "";

    if (!this.player) {
      const cached = this.client.getCachedUsername();
      this.lbSelfName.textContent = cached ? `${cached} (Offline)` : "No Username Set";
      this.lbSelfMeta.textContent =
        queuedCount > 0
          ? `${queuedCount} offline ${queuedCount === 1 ? "score" : "scores"} queued — will auto-sync when online`
          : "Pick a unique username to save scores on this device";
      this.btnLbEditCallsign.textContent = "Set Username";
      return;
    }

    this.lbSelfName.textContent = this.player.username;
    const rankStr = this.player.rank ? `Rank #${this.player.rank}` : "Unranked";
    const bestStr = `Best ${this.player.bestScore.toLocaleString()}`;
    const winsStr = `${this.player.wins} ${this.player.wins === 1 ? "Win" : "Wins"}`;
    const runsStr = `${this.player.totalRuns} ${this.player.totalRuns === 1 ? "Game" : "Games"}`;
    this.lbSelfMeta.textContent = `${rankStr} · ${bestStr} · ${winsStr} · ${runsStr}${queuedSuffix}`;
    this.btnLbEditCallsign.textContent = "Edit Username";
  }

  private makeCrownSvg(): SVGSVGElement {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 32 24");
    svg.setAttribute("class", "champ-crown-svg");
    svg.setAttribute("aria-hidden", "true");

    const path = document.createElementNS(ns, "path");
    path.setAttribute("d", "M2 19L5 6L12 12L16 3L20 12L27 6L30 19H2Z");
    path.setAttribute("fill", "#ECC054");
    path.setAttribute("stroke", "#FFF2C2");
    path.setAttribute("stroke-width", "1.4");
    path.setAttribute("stroke-linejoin", "round");
    svg.appendChild(path);

    const base = document.createElementNS(ns, "rect");
    base.setAttribute("x", "3");
    base.setAttribute("y", "20.5");
    base.setAttribute("width", "26");
    base.setAttribute("height", "2.2");
    base.setAttribute("fill", "#FFE18C");
    svg.appendChild(base);

    return svg;
  }

  private renderLeaderboard(): void {
    this.updateLeaderboardMeta();
    this.renderSelfFooter();

    const snap = this.boards[this.activeSort];
    this.lbPodium.textContent = "";
    this.lbTableBody.textContent = "";

    if (this.boardError) {
      this.lbEmptyState.textContent = "";
      this.lbEmptyState.classList.add("is-visible", "is-error");

      const title = document.createElement("div");
      title.className = "lb-error-title";
      if (this.boardErrorCode === "OFFLINE") {
        title.textContent = "You're Offline";
      } else if (this.boardErrorCode === "DB_NOT_CONFIGURED") {
        title.textContent = "Global Leaderboard Not Connected";
      } else {
        title.textContent = "Leaderboard Temporarily Unavailable";
      }

      const detail = document.createElement("p");
      detail.className = "lb-error-detail";
      const queuedCount = this.getPendingOfflineCount();
      detail.textContent =
        queuedCount > 0
          ? `${this.boardError} (${queuedCount} offline ${queuedCount === 1 ? "score" : "scores"} queued to sync automatically.)`
          : this.boardError;

      const actions = document.createElement("div");
      actions.className = "lb-error-actions";

      const retryBtn = document.createElement("button");
      retryBtn.type = "button";
      retryBtn.className = "lb-retry-btn";
      retryBtn.textContent =
        this.boardErrorCode === "OFFLINE" ? "Check Connection" : "Retry Connection";
      retryBtn.addEventListener("click", () => {
        retryBtn.disabled = true;
        retryBtn.textContent = "Checking...";
        void this.syncProfileAndBoardsOnReconnect();
      });

      const playOfflineBtn = document.createElement("button");
      playOfflineBtn.type = "button";
      playOfflineBtn.className = "lb-retry-btn lb-retry-btn-muted";
      playOfflineBtn.textContent =
        this.boardErrorCode === "OFFLINE" ? "Play Offline" : "Play Unranked";
      playOfflineBtn.addEventListener("click", () => {
        this.closeLeaderboard(true);
        this.callbacks.onStartFlight("quest");
      });

      actions.append(retryBtn, playOfflineBtn);
      this.lbEmptyState.append(title, detail, actions);
      return;
    }

    this.lbEmptyState.classList.remove("is-error");

    if (!snap || snap.entries.length === 0) {
      this.lbEmptyState.classList.add("is-visible");
      this.lbEmptyState.textContent =
        this.activeSort === "speed"
          ? "No boss victories yet — defeat the giant T-Rex to claim the fastest time."
          : "No runs recorded yet — take off and claim #1.";
      return;
    }

    this.lbEmptyState.classList.remove("is-visible");

    const leader = snap.entries[0];
    const topScore = Math.max(1, leader.bestScore);
    const fastestTime = Math.max(1, leader.bestTimeSec ?? 1);

    // 1. #1 Champion Spotlight Banner
    const champ = document.createElement("article");
    champ.className = "lb-champion-banner";
    if (leader.isMe) champ.classList.add("is-me");
    if (this.lastFlashedPilot && leader.username.toLowerCase() === this.lastFlashedPilot) {
      champ.classList.add("is-live-flash");
    }

    const champLeft = document.createElement("div");
    champLeft.className = "champ-left";

    const champRankCol = document.createElement("div");
    champRankCol.className = "champ-rank-col";
    champRankCol.appendChild(this.makeCrownSvg());
    const champRankNum = document.createElement("span");
    champRankNum.className = "champ-rank-num tabular-nums";
    champRankNum.textContent = "01";
    champRankCol.appendChild(champRankNum);

    const champIdentity = document.createElement("div");
    champIdentity.className = "champ-identity";

    const champNameRow = document.createElement("div");
    champNameRow.className = "champ-name-row";
    const champName = document.createElement("span");
    champName.className = "champ-name";
    champName.textContent = leader.username;
    champNameRow.appendChild(champName);
    if (leader.isMe) {
      const you = document.createElement("span");
      you.className = "you-inline-tag";
      you.textContent = "YOU";
      champNameRow.appendChild(you);
    }

    const champDetail = document.createElement("div");
    champDetail.className = "champ-detail tabular-nums";
    const leaderRunMeta =
      leader.wins > 0
        ? `${leader.wins} ${leader.wins === 1 ? "Win" : "Wins"} · Best ${formatTimeSec(leader.bestTimeSec)} · x${leader.bestCombo} Combo`
        : leader.bestScore === 0 && leader.totalRuns === 0
          ? "Joined · Ready to Fly"
          : `${leader.bestRelays}/6 Rings · x${leader.bestCombo} Combo`;
    champDetail.textContent =
      this.activeSort === "speed"
        ? `${leader.bestScore.toLocaleString()} pts · ${leader.wins} ${leader.wins === 1 ? "Win" : "Wins"} · x${leader.bestCombo}`
        : leaderRunMeta;

    champIdentity.append(champNameRow, champDetail);
    champLeft.append(champRankCol, champIdentity);

    const champRight = document.createElement("div");
    champRight.className = "champ-right";
    const champScore = document.createElement("div");
    champScore.className = "champ-score tabular-nums";
    champScore.textContent =
      this.activeSort === "speed"
        ? formatTimeSec(leader.bestTimeSec)
        : leader.bestScore.toLocaleString();
    const champUnit = document.createElement("div");
    champUnit.className = "champ-unit";
    champUnit.textContent = this.activeSort === "speed" ? "FASTEST WIN" : "TOP SCORE";
    champRight.append(champScore, champUnit);

    champ.append(champLeft, champRight);
    this.lbPodium.appendChild(champ);

    // 2. Arcade Ranked Score Strips (Ranks #2+)
    for (let i = 1; i < snap.entries.length; i++) {
      const entry = snap.entries[i];
      const ratio =
        this.activeSort === "speed"
          ? Math.max(0.18, Math.min(1, fastestTime / Math.max(1, entry.bestTimeSec ?? fastestTime)))
          : Math.max(0.08, Math.min(1, entry.bestScore / topScore));
      this.lbTableBody.appendChild(this.createRankStrip(entry, ratio));
    }
  }

  private createRankStrip(entry: LeaderboardEntry, ratio: number): HTMLLIElement {
    const li = document.createElement("li");
    li.className = "lb-strip";
    if (entry.isMe) li.classList.add("is-me");
    if (entry.rank === 2) li.classList.add("is-silver");
    if (entry.rank === 3) li.classList.add("is-bronze");
    if (this.lastFlashedPilot && entry.username.toLowerCase() === this.lastFlashedPilot) {
      li.classList.add("is-live-flash");
    }

    const rankEl = document.createElement("span");
    rankEl.className = "strip-rank tabular-nums";
    rankEl.textContent = String(entry.rank).padStart(2, "0");

    const mainCol = document.createElement("div");
    mainCol.className = "strip-main";

    const nameRow = document.createElement("div");
    nameRow.className = "strip-name-row";
    const nameSpan = document.createElement("span");
    nameSpan.className = "strip-name";
    nameSpan.textContent = entry.username;
    nameRow.appendChild(nameSpan);
    if (entry.isMe) {
      const you = document.createElement("span");
      you.className = "you-inline-tag";
      you.textContent = "YOU";
      nameRow.appendChild(you);
    }

    const subSpan = document.createElement("div");
    subSpan.className = "strip-sub tabular-nums";
    subSpan.textContent =
      this.activeSort === "speed"
        ? `${entry.bestScore.toLocaleString()} pts · ${entry.wins}W · x${entry.bestCombo}`
        : entry.wins > 0
          ? `${entry.wins}W · ${formatTimeSec(entry.bestTimeSec)} · x${entry.bestCombo}`
          : entry.bestScore === 0 && entry.totalRuns === 0
            ? "Joined · Ready to Fly"
            : `${entry.bestRelays}/6 Rings · x${entry.bestCombo}`;

    mainCol.append(nameRow, subSpan);

    const scoreEl = document.createElement("span");
    scoreEl.className = "strip-score tabular-nums";
    scoreEl.textContent =
      this.activeSort === "speed"
        ? formatTimeSec(entry.bestTimeSec)
        : entry.bestScore.toLocaleString();

    const barTrack = document.createElement("span");
    barTrack.className = "strip-bar-trace";
    barTrack.setAttribute("aria-hidden", "true");
    barTrack.style.transform = `scaleX(${ratio.toFixed(3)})`;

    li.append(rankEl, mainCol, scoreEl, barTrack);
    return li;
  }
}
