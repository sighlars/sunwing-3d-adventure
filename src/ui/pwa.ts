import { registerSW } from "virtual:pwa-register";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
}

const BANNER_DISMISSED_KEY = "sunwing_pwa_banner_dismissed_v1";

/**
 * Manages SUNWING's Progressive Web App lifecycle:
 * - Registers the auto-updating Workbox Service Worker
 * - Always exposes an in-app Install button + Title Screen install banner when not yet installed
 * - Triggers the native browser `beforeinstallprompt` dialog when available, or opens
 *   platform-specific install instructions (iOS Safari, Android Chrome, or Desktop)
 * - Auto-hides install controls when running in installed standalone/fullscreen mode
 * - Displays an accurate offline indicator toast whenever connectivity drops
 */
export class PwaController {
  private deferredPrompt: BeforeInstallPromptEvent | null = null;
  private isInstalled = false;
  private isIOS = false;
  private isAndroid = false;
  private isInstallModalOpen = false;
  private bannerDismissed = false;

  private readonly btnInstall: HTMLButtonElement | null;
  private readonly installBanner: HTMLElement | null;
  private readonly bannerSub: HTMLElement | null;
  private readonly btnBannerInstall: HTMLButtonElement | null;
  private readonly btnBannerDismiss: HTMLButtonElement | null;
  private readonly installModal: HTMLElement | null;
  private readonly installSubtitle: HTMLElement | null;
  private readonly installSteps: HTMLOListElement | null;
  private readonly btnModalClose: HTMLButtonElement | null;
  private readonly offlineToast: HTMLElement | null;

  constructor() {
    this.btnInstall = document.getElementById("btn-pwa-install") as HTMLButtonElement | null;
    this.installBanner = document.getElementById("pwa-install-banner");
    this.bannerSub = document.getElementById("pwa-banner-sub");
    this.btnBannerInstall = document.getElementById(
      "btn-pwa-banner-install"
    ) as HTMLButtonElement | null;
    this.btnBannerDismiss = document.getElementById(
      "btn-pwa-banner-dismiss"
    ) as HTMLButtonElement | null;
    this.installModal = document.getElementById("pwa-ios-modal");
    this.installSubtitle = document.getElementById("pwa-install-subtitle");
    this.installSteps = document.getElementById("pwa-install-steps") as HTMLOListElement | null;
    this.btnModalClose = document.getElementById("btn-pwa-ios-close") as HTMLButtonElement | null;
    this.offlineToast = document.getElementById("pwa-offline-toast");

    this.initServiceWorker();
    this.detectEnvironment();
    this.wireInstallEvents();
    this.wireOfflineIndicator();
    this.syncInstallUi();
  }

  public isBlockingHotkeys(): boolean {
    return this.isInstallModalOpen;
  }

  private initServiceWorker(): void {
    try {
      if (import.meta.env.DEV) {
        if ("serviceWorker" in navigator) {
          void navigator.serviceWorker
            .getRegistrations()
            .then((regs) => Promise.all(regs.map((r) => r.unregister())))
            .catch(() => undefined);
        }
        return;
      }
      registerSW({
        immediate: true,
        onRegisterError() {
          // Gracefully ignore restricted iframe/sandbox registration contexts
        },
      });
    } catch {
      // Ignore unsupported environments
    }
  }

  private detectEnvironment(): void {
    this.isInstalled =
      window.matchMedia?.("(display-mode: standalone)").matches ||
      window.matchMedia?.("(display-mode: fullscreen)").matches ||
      (window.navigator as unknown as { standalone?: boolean }).standalone === true;

    const ua = window.navigator.userAgent.toLowerCase();
    const isTouchMac = navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1;
    this.isIOS = /iphone|ipad|ipod/.test(ua) || isTouchMac;
    this.isAndroid = /android/.test(ua);

    try {
      this.bannerDismissed = window.sessionStorage.getItem(BANNER_DISMISSED_KEY) === "1";
    } catch {
      this.bannerDismissed = false;
    }
  }

  private wireInstallEvents(): void {
    window.addEventListener("beforeinstallprompt", (ev: Event) => {
      ev.preventDefault();
      this.deferredPrompt = ev as BeforeInstallPromptEvent;
      // Re-surface the banner when the native browser install prompt becomes ready
      this.bannerDismissed = false;
      this.syncInstallUi();
    });

    window.addEventListener("appinstalled", () => {
      this.isInstalled = true;
      this.deferredPrompt = null;
      this.closeInstallModal();
      this.syncInstallUi();
    });

    const triggerInstall = async (btn?: HTMLButtonElement | null) => {
      btn?.blur();
      if (this.deferredPrompt) {
        try {
          await this.deferredPrompt.prompt();
          const { outcome } = await this.deferredPrompt.userChoice;
          if (outcome === "accepted") {
            this.isInstalled = true;
            this.deferredPrompt = null;
            this.syncInstallUi();
            return;
          }
        } catch {
          // Fall through to manual guide if browser rejected prompt
        }
        return;
      }

      if (!this.isInstalled) {
        this.openInstallModal();
      }
    };

    this.btnInstall?.addEventListener("click", (e) => {
      void triggerInstall(e.currentTarget as HTMLButtonElement);
    });

    this.btnBannerInstall?.addEventListener("click", (e) => {
      void triggerInstall(e.currentTarget as HTMLButtonElement);
    });

    this.btnBannerDismiss?.addEventListener("click", (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.bannerDismissed = true;
      try {
        window.sessionStorage.setItem(BANNER_DISMISSED_KEY, "1");
      } catch {
        // Ignore restricted storage
      }
      this.syncInstallUi();
    });

    this.btnModalClose?.addEventListener("click", () => this.closeInstallModal());
    this.installModal?.addEventListener("click", (ev) => {
      if (ev.target === this.installModal) this.closeInstallModal();
    });
    window.addEventListener("keydown", (ev) => {
      if (ev.code === "Escape" && this.isInstallModalOpen) {
        ev.preventDefault();
        this.closeInstallModal();
      }
    });
  }

  private wireOfflineIndicator(): void {
    const syncOnline = () => {
      if (!this.offlineToast) return;
      const offline = typeof navigator !== "undefined" && navigator.onLine === false;
      if (offline) {
        delete this.offlineToast.dataset.syncToast;
        this.offlineToast.textContent =
          "Offline · Scores are queued locally and will auto-sync when online";
        this.offlineToast.classList.add("is-visible");
      } else if (this.offlineToast.dataset.syncToast !== "1") {
        this.offlineToast.classList.remove("is-visible");
      }
    };

    window.addEventListener("online", syncOnline);
    window.addEventListener("offline", syncOnline);
    syncOnline();
  }

  private syncInstallUi(): void {
    const canOfferInstall = !this.isInstalled;
    this.btnInstall?.classList.toggle("is-visible", canOfferInstall);
    this.installBanner?.classList.toggle("is-visible", canOfferInstall && !this.bannerDismissed);

    if (this.bannerSub) {
      this.bannerSub.textContent = this.deferredPrompt
        ? "One tap for fullscreen offline play"
        : "Play fullscreen & offline";
    }
  }

  private populateInstallSteps(): void {
    if (!this.installSteps) return;
    this.installSteps.textContent = "";

    let subtitle = "Add SUNWING to your device for fullscreen landscape flight and offline play.";
    let steps: Array<[string, string, string]>;

    if (this.isIOS) {
      subtitle = "Add SUNWING to your iPhone or iPad home screen for fullscreen offline flight.";
      steps = [
        ["Tap the ", "Share", " button in Safari's toolbar."],
        ["Scroll down and tap ", "Add to Home Screen", "."],
        ["Tap ", "Add", " to launch SUNWING as an app."],
      ];
    } else if (this.isAndroid) {
      subtitle = "Install SUNWING on Android for fullscreen landscape flight and offline play.";
      steps = [
        ["Tap the browser ", "Menu (⋮)", " button in the top corner."],
        ["Tap ", "Install app", " or Add to Home screen."],
        ["Confirm ", "Install", " to launch SUNWING from your home screen."],
      ];
    } else {
      subtitle = "Install SUNWING as a standalone app for quick fullscreen launch and offline play.";
      steps = [
        ["Open your browser menu or look for the ", "Install", " icon in the address bar."],
        ["Select ", "Install SUNWING", " (or Add to Dock / Home Screen)."],
        ["Launch SUNWING anytime straight from your apps — even ", "offline", "."],
      ];
    }

    if (this.installSubtitle) {
      this.installSubtitle.textContent = subtitle;
    }

    for (const [before, strongText, after] of steps) {
      const li = document.createElement("li");
      li.append(document.createTextNode(before));
      const strong = document.createElement("strong");
      strong.textContent = strongText;
      li.append(strong);
      li.append(document.createTextNode(after));
      this.installSteps.appendChild(li);
    }
  }

  private openInstallModal(): void {
    if (!this.installModal) return;
    this.populateInstallSteps();
    this.isInstallModalOpen = true;
    this.installModal.classList.add("is-open");
  }

  private closeInstallModal(): void {
    if (!this.installModal) return;
    this.isInstallModalOpen = false;
    this.installModal.classList.remove("is-open");
  }
}
