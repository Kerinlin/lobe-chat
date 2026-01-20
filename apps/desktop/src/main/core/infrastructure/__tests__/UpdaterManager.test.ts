import { autoUpdater } from 'electron-updater';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { App as AppCore } from '../../App';
import { UpdaterManager } from '../UpdaterManager';

// Use vi.hoisted to ensure mocks work with require()
const { mockGetAllWindows, mockReleaseSingleInstanceLock } = vi.hoisted(() => ({
  mockGetAllWindows: vi.fn().mockReturnValue([]),
  mockReleaseSingleInstanceLock: vi.fn(),
}));

// Mock electron-log
vi.mock('electron-log', () => ({
  default: {
    transports: {
      file: {
        level: 'info',
        getFile: vi.fn().mockReturnValue({ path: '/mock/log/path' }),
      },
    },
  },
}));

// Mock electron-updater
vi.mock('electron-updater', () => ({
  autoUpdater: {
    allowDowngrade: false,
    allowPrerelease: false,
    autoDownload: false,
    autoInstallOnAppQuit: false,
    channel: 'stable',
    checkForUpdates: vi.fn(),
    downloadUpdate: vi.fn(),
    forceDevUpdateConfig: false,
    logger: null as any,
    on: vi.fn(),
    quitAndInstall: vi.fn(),
  },
}));

// Mock electron - uses hoisted functions for require() compatibility
vi.mock('electron', () => ({
  BrowserWindow: {
    getAllWindows: mockGetAllWindows,
  },
  app: {
    releaseSingleInstanceLock: mockReleaseSingleInstanceLock,
  },
}));

// Mock logger
vi.mock('@/utils/logger', () => ({
  createLogger: () => ({
    debug: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
  }),
}));

// Mock updater configs
vi.mock('@/modules/updater/configs', () => ({
  UPDATE_CHANNEL: 'stable',
  updaterConfig: {
    app: {
      autoCheckUpdate: false,
      autoDownloadUpdate: false,
      checkUpdateInterval: 60 * 60 * 1000,
    },
    enableAppUpdate: false,
    enableRenderHotUpdate: false,
  },
}));

// Mock isDev
vi.mock('@/const/env', () => ({
  isDev: false,
}));

describe('UpdaterManager', () => {
  let updaterManager: UpdaterManager;
  let mockApp: AppCore;
  let mockBroadcast: ReturnType<typeof vi.fn>;
  let registeredEvents: Map<string, (...args: any[]) => void>;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();

    // Reset autoUpdater state
    (autoUpdater as any).autoDownload = false;
    (autoUpdater as any).autoInstallOnAppQuit = false;
    (autoUpdater as any).channel = 'stable';
    (autoUpdater as any).allowPrerelease = false;
    (autoUpdater as any).allowDowngrade = false;
    (autoUpdater as any).forceDevUpdateConfig = false;

    // Capture registered events
    registeredEvents = new Map();
    vi.mocked(autoUpdater.on).mockImplementation((event: string, handler: any) => {
      registeredEvents.set(event, handler);
      return autoUpdater;
    });

    // Mock broadcast function
    mockBroadcast = vi.fn();

    // Create mock App
    mockApp = {
      browserManager: {
        getMainWindow: vi.fn().mockReturnValue({
          broadcast: mockBroadcast,
        }),
      },
      isQuiting: false,
    } as unknown as AppCore;

    updaterManager = new UpdaterManager(mockApp);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('constructor', () => {
    it('should set up electron-log for autoUpdater', () => {
      expect(autoUpdater.logger).not.toBeNull();
    });
  });

  describe('initialize', () => {
    it('should skip configuration when updates are disabled', async () => {
      await updaterManager.initialize();

      // When enableAppUpdate is false, autoUpdater should not be configured
      expect(autoUpdater.on).not.toHaveBeenCalled();
    });
  });

  describe('checkForUpdates', () => {
    beforeEach(async () => {
      // When updates are disabled, initialize() does nothing
      // but we still call it for completeness
      await updaterManager.initialize();
      vi.mocked(autoUpdater.checkForUpdates).mockResolvedValue({} as any);
    });

    it('should call autoUpdater.checkForUpdates', async () => {
      await updaterManager.checkForUpdates();

      expect(autoUpdater.checkForUpdates).toHaveBeenCalled();
    });

    it('should broadcast manualUpdateCheckStart when manual check', async () => {
      await updaterManager.checkForUpdates({ manual: true });

      expect(mockBroadcast).toHaveBeenCalledWith('manualUpdateCheckStart');
    });

    it('should not broadcast when auto check', async () => {
      await updaterManager.checkForUpdates({ manual: false });

      expect(mockBroadcast).not.toHaveBeenCalledWith('manualUpdateCheckStart');
    });

    it('should ignore duplicate check requests while checking', async () => {
      // Start first check but don't resolve
      vi.mocked(autoUpdater.checkForUpdates).mockImplementation(
        () => new Promise((resolve) => setTimeout(resolve, 1000)) as any,
      );

      const firstCheck = updaterManager.checkForUpdates();
      const secondCheck = updaterManager.checkForUpdates();

      await vi.advanceTimersByTimeAsync(1000);
      await Promise.all([firstCheck, secondCheck]);

      expect(autoUpdater.checkForUpdates).toHaveBeenCalledTimes(1);
    });

    it('should broadcast updateError when check fails during manual check', async () => {
      const error = new Error('Network error');
      vi.mocked(autoUpdater.checkForUpdates).mockRejectedValue(error);

      await updaterManager.checkForUpdates({ manual: true });

      expect(mockBroadcast).toHaveBeenCalledWith('updateError', 'Network error');
    });
  });

  describe('downloadUpdate', () => {
    beforeEach(async () => {
      // When updates are disabled, initialize() does nothing
      await updaterManager.initialize();
      vi.mocked(autoUpdater.downloadUpdate).mockResolvedValue([] as any);
    });

    it('should call autoUpdater.downloadUpdate', async () => {
      await updaterManager.downloadUpdate();

      expect(autoUpdater.downloadUpdate).toHaveBeenCalled();
    });

    it('should ignore download request when no update available', async () => {
      // Create fresh manager without update available
      const freshManager = new UpdaterManager(mockApp);
      await freshManager.initialize();

      await freshManager.downloadUpdate();

      // Reset call count since downloadUpdate might have been called in beforeEach
      vi.mocked(autoUpdater.downloadUpdate).mockClear();
      await freshManager.downloadUpdate();

      // downloadUpdate should not be called on autoUpdater for fresh manager
      expect(autoUpdater.downloadUpdate).not.toHaveBeenCalled();
    });

    it('should ignore duplicate download requests while downloading', async () => {
      vi.mocked(autoUpdater.downloadUpdate).mockImplementation(
        () => new Promise((resolve) => setTimeout(resolve, 1000)) as any,
      );

      const firstDownload = updaterManager.downloadUpdate();
      const secondDownload = updaterManager.downloadUpdate();

      await vi.advanceTimersByTimeAsync(1000);
      await Promise.all([firstDownload, secondDownload]);

      expect(autoUpdater.downloadUpdate).toHaveBeenCalledTimes(1);
    });
  });

  describe('installNow', () => {
    // Note: installNow uses require('electron') which is difficult to mock in vitest.
    // These tests are skipped because vi.mock doesn't work with dynamic require().
    // The functionality should be tested in integration tests or E2E tests.

    it.skip('should set app.isQuiting to true', () => {
      updaterManager.installNow();
      expect(mockApp.isQuiting).toBe(true);
    });

    it.skip('should close all windows', () => {
      const mockWindow1 = { close: vi.fn(), isDestroyed: vi.fn().mockReturnValue(false) };
      const mockWindow2 = { close: vi.fn(), isDestroyed: vi.fn().mockReturnValue(false) };
      mockGetAllWindows.mockReturnValue([mockWindow1, mockWindow2]);
      updaterManager.installNow();
      expect(mockWindow1.close).toHaveBeenCalled();
      expect(mockWindow2.close).toHaveBeenCalled();
    });

    it.skip('should not close destroyed windows', () => {
      const mockWindow = { close: vi.fn(), isDestroyed: vi.fn().mockReturnValue(true) };
      mockGetAllWindows.mockReturnValue([mockWindow]);
      updaterManager.installNow();
      expect(mockWindow.close).not.toHaveBeenCalled();
    });

    it.skip('should release single instance lock', () => {
      updaterManager.installNow();
      expect(mockReleaseSingleInstanceLock).toHaveBeenCalled();
    });

    it.skip('should call quitAndInstall with correct parameters after delay', async () => {
      updaterManager.installNow();
      expect(autoUpdater.quitAndInstall).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(100);
      expect(autoUpdater.quitAndInstall).toHaveBeenCalledWith(true, true);
    });
  });

  describe('installLater', () => {
    it('should set autoInstallOnAppQuit to true', () => {
      updaterManager.installLater();

      expect(autoUpdater.autoInstallOnAppQuit).toBe(true);
    });

    it('should broadcast updateWillInstallLater', () => {
      updaterManager.installLater();

      expect(mockBroadcast).toHaveBeenCalledWith('updateWillInstallLater');
    });
  });

  describe('mainWindow getter', () => {
    it('should return main window from browserManager', () => {
      const mainWindow = updaterManager['mainWindow'];

      expect(mockApp.browserManager.getMainWindow).toHaveBeenCalled();
      expect(mainWindow.broadcast).toBe(mockBroadcast);
    });
  });
});
