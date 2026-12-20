export function systemAudioErrorMessage(error: unknown, action: 'capture' | 'test') {
  const message = error instanceof Error ? error.message : String(error);
  const isElectron = typeof window !== 'undefined' && Boolean(window.electronAPI);
  if (/requested device not found|notfounderror/i.test(message)) {
    if (!isElectron) {
      return `System audio ${action} could not find a browser capture source. Select the Chrome tab playing audio and enable Share with tab audio; sharing the entire screen is not required.`;
    }
    return /Windows/i.test(navigator.userAgent)
      ? `System audio ${action} could not find a capture device. Confirm Windows has an active display and playback device, start audio playback, restart Electron, and retry.`
      : `System audio ${action} could not find a capture device. Confirm a display and audio source are available, then restart Electron and retry.`;
  }
  if (/not supported/i.test(message)) {
    if (!isElectron) {
      return `This browser could not start audio sharing. Select the Chrome tab playing audio and enable Share with tab audio; sharing the entire screen is not required. Browser security requires a share selection. Electron can capture system audio without a share picker.`;
    }
    const userAgent = navigator.userAgent;
    const isMacOS = /Macintosh|Mac OS X/i.test(userAgent);
    return isMacOS
      ? `System audio ${action} needs macOS 13 or later. On macOS 14.2 or later, allow System Audio Recording in Privacy & Security and restart. During "npm run dev", macOS may require the launching terminal or IDE to declare the audio usage description; otherwise use the packaged app.`
      : /Windows/i.test(userAgent)
        ? `System audio ${action} is unavailable. On Windows, restart the Electron app and play audio through an active output device.`
        : `System audio ${action} is supported in Electron on Windows and macOS 13 or later.`;
  }
  return `System audio ${action} failed: ${message}`;
}
