import { autoUpdater } from 'electron-updater';
import { BrowserWindow, dialog } from 'electron';
import * as log from 'electron-log';

// ─── Auto-Updater ──────────────────────────────────────────────────────────
// Checks GitHub Releases for new versions on startup.
// Unsigned builds: no code signature verification.
// ────────────────────────────────────────────────────────────────────────────

export function initAutoUpdater(mainWindow: BrowserWindow): void {
  // Configure logging
  autoUpdater.logger = log;

  // Don't auto-download — let the user decide
  autoUpdater.autoDownload = false;

  // Allow pre-release versions (optional, disable for stable-only)
  autoUpdater.allowPrerelease = false;

  // ─── Events ────────────────────────────────────────────────────────────

  autoUpdater.on('checking-for-update', () => {
    log.info('Auto-updater: checking for update...');
  });

  autoUpdater.on('update-available', (info) => {
    log.info(`Auto-updater: update available — v${info.version}`);
    dialog
      .showMessageBox(mainWindow, {
        type: 'info',
        title: 'Update Available',
        message: `A new version (v${info.version}) is available.`,
        detail: 'Would you like to download and install it now?',
        buttons: ['Download', 'Later'],
        defaultId: 0,
      })
      .then((result) => {
        if (result.response === 0) {
          autoUpdater.downloadUpdate();
        }
      });
  });

  autoUpdater.on('update-not-available', () => {
    log.info('Auto-updater: no update available.');
  });

  autoUpdater.on('download-progress', (progress) => {
    const msg = `Download speed: ${Math.round(progress.bytesPerSecond / 1024)} KB/s — ${Math.round(progress.percent)}%`;
    log.info(msg);
    mainWindow.setProgressBar(progress.percent / 100);
  });

  autoUpdater.on('update-downloaded', (info) => {
    log.info(`Auto-updater: update downloaded — v${info.version}`);
    mainWindow.setProgressBar(-1); // Remove progress bar
    dialog
      .showMessageBox(mainWindow, {
        type: 'info',
        title: 'Update Ready',
        message: `Version ${info.version} has been downloaded.`,
        detail: 'The app will restart to apply the update.',
        buttons: ['Restart Now', 'Later'],
        defaultId: 0,
      })
      .then((result) => {
        if (result.response === 0) {
          autoUpdater.quitAndInstall();
        }
      });
  });

  autoUpdater.on('error', (err) => {
    log.error('Auto-updater error:', err);
  });

  // ─── Check for updates (after a short delay to let the app load) ──────

  setTimeout(() => {
    autoUpdater.checkForUpdates().catch((err) => {
      log.error('Auto-updater: failed to check for updates:', err);
    });
  }, 5000);
}
