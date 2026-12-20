'use strict';

const SYSTEM_AUDIO_SOURCE_OPTIONS = {
  types: ['screen'],
  thumbnailSize: { width: 1, height: 1 },
};

function isAllowedCapturePermission(permission, isFirstPartyMainFrame = false) {
  return permission === 'media' || (permission === 'display-capture' && isFirstPartyMainFrame);
}

function supportsSystemAudioCapture(platform, systemVersion) {
  if (platform === 'win32') return true;
  if (platform !== 'darwin') return false;

  // Electron's native macOS loopback capture is available from macOS 13.
  const macOSMajorVersion = Number.parseInt(String(systemVersion || '').split('.')[0], 10);
  return Number.isInteger(macOSMajorVersion) && macOSMajorVersion >= 13;
}

function createSystemAudioCaptureHandler({ platform, systemVersion, getSources, logger = console }) {
  return async (_request, callback) => {
    if (!supportsSystemAudioCapture(platform, systemVersion)) {
      callback({});
      return;
    }

    try {
      const screenSources = await getSources(SYSTEM_AUDIO_SOURCE_OPTIONS);
      const windowSources = screenSources.length > 0
        ? []
        : await getSources({ ...SYSTEM_AUDIO_SOURCE_OPTIONS, types: ['window'] });
      const source = screenSources[0] || windowSources[0];
      callback(source ? { video: source, audio: 'loopback' } : {});
    } catch (error) {
      logger.error('[AUDIO] System-audio source setup failed:', error);
      callback({});
    }
  };
}

module.exports = {
  createSystemAudioCaptureHandler,
  isAllowedCapturePermission,
  supportsSystemAudioCapture,
};
