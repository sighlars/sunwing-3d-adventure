import { registerSW } from "virtual:pwa-register";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
}

/**
 * Manages SUNWING's Progressive Web App lifecycle:
 * - Registers the auto-updating Workbox Service Worker
 * - Wires the in-app Install button (Chromium beforeinstallprompt + iOS Safari guide)
 * - Auto-hides install controls when running in installed standalone/fullscreen mode
 * - Displays a non-intrusive offline indicator banner whenever connectivity drops
 */
export class PwaController {
  private deferredPrompt: BeforeInstallPromptEvent | null = null;
  private isInstalled = false;
  private isIOS = false;
  private isIosModalOpen = false;

  private readonly btnInstall: HTMLButtonElement | null;
  private readonly iosModal: HTMLElement | null;
  private readonly btnIosClose: HTMLButtonElement | null;
  private readonly offlineToast: HTMLElement | null;

  constructor() {
    this.btnInstall = document.getElementById("btn-pwa-install") as HTMLButtonElement | null;
    this.iosModal = document.getElementById("pwa-ios-modal");
    this.btnIosClose = document.getElementById("btn-pwa-ios-close") as HTMLButtonElement | null;
    this.offlineToast = document.getElementById("pwa-offline-toast");

    this.initServiceWorker();
    this.detectEnvironment();
    this.wireInstallEvents();
    this.wireOfflineIndicator();
    this.syncInstallButton();
  }

  public isBlockingHotkeys(): boolean {
    return this.isIosModalOpen;
  }

  private initServiceWorker(): void {
    try {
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
    const isTouchMac =
      navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1;
    this.isIOS = /iphone|ipad|ipod/.test(ua) || isTouchMac;
  }

  private wireInstallEvents(): void {
    window.addEventListener("beforeinstallprompt", (ev: Event) => {
      ev.preventDefault();
      this.deferredPrompt = ev as BeforeInstallPromptEvent;
      this.syncInstallButton();
    });

    window.addEventListener("appinstalled", () => {
      this.isInstalled = true;
      this.deferredPrompt = null;
      this.closeIosModal();
      this.syncInstallButton();
    });

    this.btnInstall?.addEventListener("click", async (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      if (this.deferredPrompt) {
        try {
          await this.deferredPrompt.prompt();
          const { outcome } = await this.deferredPrompt.userChoice;
          if (outcome === "accepted") {
            this.isInstalled = true;
            this.deferredPrompt = null;
            this.syncInstallButton();
          }
        } catch {
          // Ignore dismissed/aborted prompt
        }
        return;
      }

      if (this.isIOS && !this.isInstalled) {
        this.openIosModal();
      }
    });

    this.btnIosClose?.addEventListener("click", () => this.closeIosModal());
    this.iosModal?.addEventListener("click", (ev) => {
      if (ev.target === this.iosModal) this.closeIosModal();
    });
    window.addEventListener("keydown", (ev) => {
      if (ev.code === "Escape" && this.isIosModalOpen) {
        ev.preventDefault();
        this.closeIosModal();
      }
    });
  }

  private wireOfflineIndicator(): void {
    const syncOnline = () => {
      if (!this.offlineToast) return;
      const offline = typeof navigator !== "undefined" && navigator.onLine === false;
      this.offlineToast.classList.toggle("is-visible", offline);
    };

    window.addEventListener("online", syncOnline);
    window.addEventListener("offline", syncOnline);
    syncOnline();
  }

  private syncInstallButton(): void {
    if (!this.btnInstall) return;
    const shouldShow = !this.isInstalled && (Boolean(this.deferredPrompt) || this.isIOS);
    this.btnInstall.classList.toggle("is-visible", shouldShow);
  }

  private openIosModal(): void {
    if (!this.iosModal) return;
    this.isIosModalOpen = true;
    this.iosModal.classList.add("is-open");
  }

  private closeIosModal(): void {
    if (!this.iosModal) return;
    this.isIosModalOpen = false;
    this.iosModal.classList.remove("is-open");
  }
}
