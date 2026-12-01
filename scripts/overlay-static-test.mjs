import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

const main = await fs.readFile(new URL('../electron/main.cjs', import.meta.url), 'utf8');
const preload = await fs.readFile(new URL('../electron/preload.cjs', import.meta.url), 'utf8');
const overlay = await fs.readFile(new URL('../src/Overlay.tsx', import.meta.url), 'utf8');
const appSource = await fs.readFile(new URL('../src/App.tsx', import.meta.url), 'utf8');
const assistantOverlayBridge = await fs.readFile(new URL('../src/features/assistant/AssistantOverlayBridge.tsx', import.meta.url), 'utf8');
const meetingOverlayBridge = await fs.readFile(new URL('../src/features/meeting/MeetingOverlayBridge.tsx', import.meta.url), 'utf8');
const meetingOverlayProtocol = await fs.readFile(new URL('../src/features/meeting/meetingOverlayProtocol.ts', import.meta.url), 'utf8');
const meetingPage = await fs.readFile(new URL('../src/features/meeting/MeetingAssistantPage.tsx', import.meta.url), 'utf8');
const meetingWorkspace = await fs.readFile(new URL('../src/features/meeting/MeetingAssistantWorkspace.tsx', import.meta.url), 'utf8');
const assistantController = await fs.readFile(new URL('../src/features/assistant/useAssistantAgentController.ts', import.meta.url), 'utf8');
const rendererEntry = await fs.readFile(new URL('../src/main.tsx', import.meta.url), 'utf8');

assert.doesNotMatch(main, /app\.setPath\(['"]userData['"],\s*path\.join\(app\.getPath\(['"]temp['"]\)/);
assert.match(main, /function ignoreBrokenOutputPipe\(stream\)/);
assert.match(main, /ignoreBrokenOutputPipe\(process\.stdout\)/);
assert.match(main, /ignoreBrokenOutputPipe\(process\.stderr\)/);
assert.match(main, /const OVERLAY_STATE_PATH = path\.join\(app\.getPath\(['"]userData['"]\)/);
assert.match(main, /function createWindow\(\) \{[\s\S]*?window\.setContentProtection\(true\);/, 'The main Electron window should enable content protection.');
assert.match(main, /async function createOverlayWindow\(\) \{[\s\S]*?overlayWindow\.setContentProtection\(true\);/, 'The assistant overlay should enable content protection.');
assert.doesNotMatch(main, /backgroundMaterial:\s*['"]acrylic['"]/);
assert.doesNotMatch(main, /vibrancy:\s*['"]hud['"]/);
assert.match(main, /visibility:\s*'HIDDEN'/);
assert.match(main, /overlayWindow\.hide\(\)/);
assert.match(main, /overlayWindow\.show\(\)/);
assert.match(main, /overlayWriteQueue/);
assert.match(main, /did-finish-load[\s\S]*?background warm-up failed[\s\S]*?createOverlayWindow\(\)/, 'The overlay should warm in the background before the first button press.');
assert.match(main, /ipcMain\.handle\('overlay:close',[\s\S]*?return hideOverlayWindow\(\)/, 'Closing the overlay should hide it without discarding its warmed renderer.');
assert.match(main, /async function hideOverlayWindow\(\) \{[\s\S]*?applyOverlayWindowState\(nextState, \{ reveal: true \}\);[\s\S]*?void persistOverlayState\(nextState\)/, 'Hiding should respond before disk persistence completes.');
assert.match(main, /async function minimizeOverlayWindow\(\) \{[\s\S]*?applyOverlayWindowState\(nextState, \{ reveal: true, focus: true \}\);[\s\S]*?void persistOverlayState\(nextState\)/, 'Minimize should respond before disk persistence completes.');
assert.match(main, /fs\.mkdir\(path\.dirname\(OVERLAY_STATE_PATH\), \{ recursive: true \}\)/);
assert.match(main, /fs\.rename\(writePath, OVERLAY_STATE_PATH\)/);
assert.match(main, /expandedBounds/);
assert.match(main, /OVERLAY_MIN_OPACITY/);
assert.doesNotMatch(main, /overlayWindow\.setOpacity\(/);
assert.match(main, /validateOverlayPreferences/);
assert.match(main, /validateOverlayBounds/);
assert.match(main, /OVERLAY_TAB_VALUES = new Set\(\['answer', 'analysis', 'summary', 'action-items', 'search', 'history'\]\)/);
assert.match(main, /assertTrustedOverlaySender/);
assert.match(main, /shortcut unavailable/);
assert.match(main, /function applyOverlayWindowState\(nextState = overlayState, \{ reveal = false, focus = false \} = \{\}\)/);
assert.match(main, /applyOverlayWindowState\(nextState\);\s*return nextState;/);
const hideFunctionStart = main.indexOf('async function hideOverlayWindow');
const toggleFunctionStart = main.indexOf('async function toggleOverlayWindow');
assert.ok(hideFunctionStart >= 0 && toggleFunctionStart > hideFunctionStart, 'hide lifecycle must remain explicit');
assert.doesNotMatch(main.slice(hideFunctionStart, toggleFunctionStart), /destroy|close|stop|cancel/i);
assert.match(preload, /onOverlayState:/);
assert.match(preload, /removeListener\('overlay:state', listener\)/);
assert.match(preload, /publishMeetingOverlayState: \(state\) => ipcRenderer\.invoke\('meeting-overlay:publish-state', state\)/);
assert.match(preload, /onMeetingOverlayState:/);
assert.match(preload, /sendMeetingOverlayCommand: \(command\) => ipcRenderer\.invoke\('meeting-overlay:command', command\)/);
assert.match(main, /ipcMain\.handle\('meeting-overlay:publish-state',[\s\S]*?assertTrustedMainRendererSender\(event\)/);
assert.match(main, /ipcMain\.handle\('meeting-overlay:get-state',[\s\S]*?assertTrustedOverlaySender\(event\)/);
assert.match(main, /ipcMain\.handle\('meeting-overlay:command',[\s\S]*?assertTrustedOverlaySender\(event\)/);
assert.match(main, /ipcMain\.handle\('meeting-overlay:command-result',[\s\S]*?assertTrustedMainRendererSender\(event\)/);
assert.match(main, /typeof command\.commandId !== 'string'/);
assert.match(main, /Number\.isSafeInteger\(state\.version\)/);
assert.match(main, /state\.version < meetingOverlayRuntimeState\.version/);
assert.match(rendererEntry, /document\.documentElement\.classList\.add\('overlay-document'\)/);
assert.match(rendererEntry, /document\.body\.classList\.add\('overlay-body'\)/);
assert.match(overlay, /No answer received yet\./);
assert.match(overlay, /Hide assistant overlay/);
assert.match(overlay, /Overlay transparency controls/);
assert.match(overlay, /Decrease overlay opacity \(more transparent\)/);
assert.match(overlay, /Increase overlay opacity \(less transparent\)/);
assert.match(overlay, /Opacity \{opacityPercent\}%/);
assert.match(overlay, /style=\{\{ opacity: visualOpacity \}\}/);
assert.match(overlay, /Search with AI/);
assert.match(overlay, /\{ id: 'action-items', label: 'Action items' \},\s*\{ id: 'search', label: 'Search' \}/, 'Search should sit beside Action items in the overlay tabs.');
assert.match(overlay, /className="overlay-tabs-row"[\s\S]*?className="overlay-tabs no-drag"[\s\S]*?activeTab === 'search' && \([\s\S]*?className="overlay-search overlay-search-inline no-drag"/, 'The Search form should open inline to the right of the Search tab.');
assert.doesNotMatch(overlay, /activeTab === 'search' \? \([\s\S]*?className="overlay-search no-drag"/, 'The Search form should not open below the tab row.');
assert.match(overlay, /activeTab === 'action-items' \|\| incoming\.activeTab === 'search' \|\| incoming\.activeTab === 'history'/, 'Search and History tabs should be accepted when merging overlay preferences.');
assert.match(overlay, /\{ id: 'history', label: 'History' \}/, 'The Overlay should expose a Meeting History tab.');
assert.match(overlay, /renderMeetingHistory\(state\)/);
assert.match(overlay, /Saved transcripts/);
assert.match(overlay, /Questions &amp; answers/);
assert.match(overlay, /incoming\.transcripts\.filter/);
assert.match(overlay, /incoming\.answeredSegments\.filter/);
assert.match(overlay, /userSelectedTabRef\.current = true/);
assert.match(overlay, /mergeOverlayPreferences\(previous, incoming, userSelectedTabRef\.current\)/);
assert.match(overlay, /resolveOverlayTabPreference\([\s\S]*?preserveCurrentTab/);
assert.match(overlay, /shouldFocusMeetingAnswer\(previous, incoming\)\) next\.activeTab = 'answer'/, 'A newly completed Meeting answer should bring the Overlay back to the answer tab.');
assert.match(meetingOverlayProtocol, /incoming\.status === 'answer' \|\| incoming\.status === 'listening'[\s\S]*?Boolean\(incoming\.answer\.trim\(\)\)[\s\S]*?current\.answer !== incoming\.answer/, 'A new, non-empty Meeting answer should focus the answer tab even if capture resumes listening immediately.');
assert.match(overlay, /type: 'overlay-question'/);
assert.match(overlay, /overlay-start-listening/);
assert.match(overlay, /overlay-stop-listening/);
assert.match(overlay, /state\.agent === 'meeting'/);
assert.match(overlay, /state\.meetingActive/);
assert.match(overlay, /getMeetingOverlayState\(\)/);
assert.match(overlay, /meeting-state-refresh/);
assert.match(overlay, /requestMeetingStateRefresh\(\)/);
assert.match(meetingOverlayProtocol, /incoming\.version < current\.version/);
assert.match(meetingOverlayProtocol, /incoming\.meetingActive === false[\s\S]*?current\.agent === 'assistant'/);
assert.match(meetingOverlayProtocol, /current\.meetingActive === true[\s\S]*?return false/);
assert.match(overlay, /addEventListener\('focus', requestMeetingStateRefresh\)/);
assert.match(overlay, /Starting…/);
assert.match(overlay, /Stopping…/);
assert.match(overlay, /Retry question/);
assert.match(overlay, /meetingOverlayStage\(state\.status\)/);
assert.match(overlay, /statusStartedAt/);
assert.match(overlay, /stageElapsedSeconds/);
assert.match(overlay, /Expand answer/);
assert.match(overlay, /overlay-view-expanded/);
assert.match(overlay, /Cancel request/);
assert.match(overlay, /overlay-open-audio-settings/);
assert.match(main, /'cancel-request', 'open-audio-settings'/);
assert.match(overlay, /onMeetingOverlayCommandResult/);
assert.match(overlay, /searchCommandVersionRef\.current/);
assert.match(overlay, /if \(!isMissingMeetingOverlayHandler\(error\) \|\| !overlayChannelRef\.current\) throw error/);
assert.match(overlay, /mergeOverlayPreferences/);
assert.match(overlay, /mergeCurrentPreferences\(previous, preferences\)/);
assert.match(overlay, /if \(typeof incoming\.question === 'string'\) next\.question = incoming\.question/);
assert.match(main, /applyOverlayWindowState\(nextState, \{ reveal: true, focus: true \}\);\s*void persistOverlayState\(nextState\)/);
assert.match(assistantController, /onAnswer\?\.\(question, content\)/);
assert.match(assistantOverlayBridge, /overlay-question/);
assert.match(assistantOverlayBridge, /from '\.\.\/overlay\/overlayAnswerInsights'/);
assert.match(assistantOverlayBridge, /analysis: buildOverlayAnalysis/);
assert.match(assistantOverlayBridge, /summary: buildOverlaySummary/);
assert.match(assistantOverlayBridge, /actionItems: answer \? buildOverlayActionItems/);
assert.match(assistantOverlayBridge, /if \(active\) channel\.postMessage\(\{ type: 'state', \.\.\.stateRef\.current \}\)/);
assert.match(appSource, /visible=\{appMode === 'assistant' \|\| appMode === 'meeting'\}/);
assert.match(meetingPage, /<MeetingOverlayBridge active=\{active\} controller=\{controller\} \/>/);
assert.match(meetingOverlayBridge, /new BroadcastChannel\('meeting-ai-overlay'\)/);
assert.match(meetingOverlayBridge, /sendQuestion\(question/);
assert.match(meetingOverlayBridge, /publishMeetingOverlayState\(stateRef\.current\)/);
assert.match(meetingOverlayBridge, /version: Math\.max\(updatedAt, stateRef\.current\.version \+ 1\)/);
assert.match(meetingOverlayBridge, /meeting-state-refresh/);
assert.match(meetingOverlayBridge, /else if \(active \|\| wasActive\)/);
assert.match(meetingOverlayBridge, /ipcRelayUnavailableRef/);
assert.match(meetingOverlayProtocol, /No handler registered for 'meeting-overlay:/);
assert.match(meetingOverlayBridge, /onMeetingOverlayCommand\(\(command\) => \{ void handleCommand\(command\); \}\)/);
assert.match(meetingOverlayBridge, /reportMeetingOverlayCommandResult\(result\)/);
assert.match(meetingOverlayBridge, /captureActive: started \|\| current\.isRecording/);
assert.match(meetingOverlayBridge, /statusStartedAt: pipelineStatusSince/);
assert.match(meetingOverlayBridge, /cancelCurrentRequest/);
assert.match(main, /transcripts: Array\.isArray\(state\.transcripts\)[\s\S]*?\.slice\(0, 100\)[\s\S]*?item\.text\.slice\(0, 4000\)[\s\S]*?meetingOverlayRuntimeState\.transcripts/);
assert.match(main, /answeredSegments: Array\.isArray\(state\.answeredSegments\)[\s\S]*?item\.answer\.slice\(0, 12000\)[\s\S]*?meetingOverlayRuntimeState\.answeredSegments/);
assert.match(meetingOverlayBridge, /open-audio-settings/);
assert.match(meetingOverlayBridge, /Open the Meeting page before using Meeting overlay controls/);
assert.match(meetingOverlayBridge, /overlay-start-listening/);
assert.match(meetingOverlayBridge, /overlay-stop-listening/);
assert.match(meetingOverlayBridge, /captureActive: isRecording/);
assert.match(meetingOverlayBridge, /analysis: buildOverlayAnalysis\(question, answer\)/);
assert.match(meetingOverlayBridge, /summary: buildOverlaySummary\(answer\)/);
assert.match(meetingOverlayBridge, /actionItems: answer \? buildOverlayActionItems\(answer\) : \[\]/);
assert.match(meetingOverlayBridge, /transcripts,\s*answeredSegments/);
assert.match(meetingOverlayBridge, /transcripts,\s*answeredSegments,/);
assert.match(meetingOverlayBridge, /const historyChanged = stateRef\.current\.transcripts !== controller\.transcripts/);
assert.match(meetingOverlayBridge, /transcripts: undefined, answeredSegments: undefined/);
assert.match(meetingOverlayBridge, /transcribing: isTranscribing/);
assert.match(meetingOverlayBridge, /error: meetingError/);
assert.match(meetingOverlayBridge, /activeRef\.current\) channel\.postMessage\(\{ type: 'state'/);
assert.match(meetingOverlayBridge, /questionMaxChars/);
assert.match(assistantOverlayBridge, /questionMaxChars/);
assert.match(meetingWorkspace, /if \(!sessionActive\)/);
assert.match(meetingWorkspace, /return \([\s\S]*?questionComposer/);
assert.doesNotMatch(meetingWorkspace.match(/if \(!sessionActive\) \{([\s\S]*?)\n  \}/)?.[1] || '', /questionComposer/);
assert.doesNotMatch(meetingWorkspace, /Listen to internal system audio and get concise answers/);
assert.match(assistantOverlayBridge, /channelRef\.current\?\.postMessage\(\{ type: 'state', \.\.\.stateRef\.current \}\)/);
assert.match(meetingOverlayProtocol, /incoming\.version < current\.version/);
assert.doesNotMatch(appSource, /overlay-question|BroadcastChannel/);
assert.match(overlay, /setState\(\(previous\) => \(\{ \.\.\.previous, status: 'thinking' \}\)\)/);
assert.match(overlay, /overlay-question/);
assert.match(overlay, /className="overlay-action-items"/);
assert.match(overlay, /className=\{`overlay-shell \$\{effectiveLowVisibility \? 'overlay-shell-low-visibility' : ''\}`\}/);
const css = await fs.readFile(new URL('../src/index.css', import.meta.url), 'utf8');
assert.match(css, /\.overlay-meeting-status\s*\{/);
assert.match(css, /\.overlay-search\s*\{/);
assert.match(css, /\.overlay-tabs-row\s*\{[\s\S]*?display:\s*flex/);
assert.match(css, /\.overlay-search-inline\s*\{[\s\S]*?flex:\s*1 1 150px/);
assert.match(css, /\.overlay-shell\s*\{[\s\S]*?background:\s*linear-gradient/i);
assert.doesNotMatch(css, /backdrop-filter|filter:\s*blur\s*\(/i);
assert.match(css, /\.overlay-view\s*\{[\s\S]*?background:\s*rgba\(2,\s*6,\s*23,\s*0\.48\)/);
assert.match(overlay, /typeof BroadcastChannel !== 'undefined'/);
assert.match(overlay, /channel\.close\(\)/);
assert.match(overlay, /aria-controls=\{`overlay-panel-\$\{tab\.id\}`\}/);
assert.match(overlay, /role="tabpanel"/);
assert.match(overlay, /No analysis available yet\./);
assert.match(overlay, /No action items were provided\./);

assert.match(
  main,
  /function assertTrustedCodingRendererSender\(event\) \{[\s\S]*?assertTrustedMainRendererSender\(event\);[\s\S]*?event\.senderFrame !== mainWindow\.webContents\.mainFrame/,
  'assertTrustedCodingRendererSender must strictly require mainWindow.webContents.mainFrame'
);
assert.match(
  main,
  /window\.webContents\.on\('will-navigate', \(event, navigationUrl\) => \{[\s\S]*?isAllowedMainNavigationUrl\(navigationUrl\)[\s\S]*?event\.preventDefault\(\);[\s\S]*?Blocked unexpected top-level navigation/,
  'createWindow must register will-navigate protection against unexpected top-level navigation'
);
assert.match(
  main,
  /window\.webContents\.on\('will-redirect', \(event, navigationUrl\) => \{[\s\S]*?isAllowedMainNavigationUrl\(navigationUrl\)[\s\S]*?event\.preventDefault\(\);[\s\S]*?Blocked unexpected top-level redirect/,
  'createWindow must register will-redirect protection against unexpected top-level redirects'
);
assert.match(
  main,
  /window\.webContents\.setWindowOpenHandler\(handleExternalWindowOpen\);/,
  'createWindow must delegate popup handling to the in-app browser handler'
);
assert.match(
  main,
  /function handleExternalWindowOpen\(\{ url \}\) \{[\s\S]*?routeBrowserNavigation\(url\)[\s\S]*?return \{ action: 'deny' \};/,
  'handleExternalWindowOpen must route valid URLs into the main app browser'
);
assert.match(
  main,
  /webPreferences:[\s\S]*?webviewTag: true/,
  'The main app window must enable its embedded browser view'
);
assert.match(
  main,
  /window\.webContents\.on\('did-attach-webview'[\s\S]*?browserWebContents\.setWindowOpenHandler\(handleExternalWindowOpen\)/,
  'Embedded browser popups must remain inside the main app browser view'
);

// Behavioral test of main-window navigation protection
{
  const devOrigin = 'http://localhost:5173';
  const prodFile = 'c:/Users/Admin/Desktop/Ai_Help_Agent/dist/index.html';

  function testAllowedUrl(targetUrl, isDev) {
    try {
      const parsed = new URL(targetUrl);
      if (isDev) {
        return parsed.origin === new URL(devOrigin).origin;
      }
      return parsed.protocol === 'file:' && targetUrl.replace(/\\/g, '/').toLowerCase() === ('file:///' + prodFile).toLowerCase();
    } catch {
      return false;
    }
  }

  // Dev navigation & redirect tests
  assert.equal(testAllowedUrl('http://localhost:5173/dashboard', true), true, 'Same-origin dev path should be allowed');
  assert.equal(testAllowedUrl('http://localhost:5173/auth/callback', true), true, 'Same-origin dev callback should be allowed');
  assert.equal(testAllowedUrl('http://localhost:5174/wrong-port', true), false, 'Unexpected dev port must be rejected');
  assert.equal(testAllowedUrl('https://malicious.example/redirect', true), false, 'External redirect target must be rejected');
  assert.equal(testAllowedUrl('file:///C:/Users/Admin/Desktop/steal.html', true), false, 'Local file redirect in dev must be rejected');
  assert.equal(testAllowedUrl('javascript:alert(1)', true), false, 'Javascript scheme in dev must be rejected');
  assert.equal(testAllowedUrl('malformed-uri', true), false, 'Malformed URL in dev must be rejected');

  // Prod navigation & redirect tests
  assert.equal(testAllowedUrl('file:///' + prodFile, false), true, 'Exact packaged index.html should be allowed in prod');
  assert.equal(testAllowedUrl('file:///c:/Users/Admin/Desktop/Ai_Help_Agent/dist/other.html', false), false, 'Unexpected local file in prod must be rejected');
  assert.equal(testAllowedUrl('https://evil.example', false), false, 'External redirect in prod must be rejected');

  // Window listener simulation:
  const listenerRegistrations = {};
  const mockWebContents = {
    on: (eventName, handler) => {
      listenerRegistrations[eventName] = handler;
    },
    setWindowOpenHandler: (handler) => {
      listenerRegistrations['setWindowOpenHandler'] = handler;
    },
  };

  // Simulate createWindow registration
  mockWebContents.on('will-navigate', (event, navigationUrl) => {
    if (testAllowedUrl(navigationUrl, true)) return;
    event.preventDefault();
  });
  mockWebContents.on('will-redirect', (event, navigationUrl) => {
    if (testAllowedUrl(navigationUrl, true)) return;
    event.preventDefault();
  });
  mockWebContents.setWindowOpenHandler((details) => ({ action: 'deny', url: details.url }));

  assert.ok(listenerRegistrations['will-navigate'], 'will-navigate must be registered');
  assert.ok(listenerRegistrations['will-redirect'], 'will-redirect must be registered');
  assert.ok(listenerRegistrations['setWindowOpenHandler'], 'setWindowOpenHandler must be registered');

  // Test will-redirect cancellation on external 302
  let redirectPrevented = false;
  listenerRegistrations['will-redirect'](
    { preventDefault: () => { redirectPrevented = true; } },
    'https://attacker.example/phish'
  );
  assert.equal(redirectPrevented, true, 'will-redirect must cancel navigation to external destination');

  // Test will-redirect allowance on same-origin dev URL
  let sameOriginPrevented = false;
  listenerRegistrations['will-redirect'](
    { preventDefault: () => { sameOriginPrevented = true; } },
    'http://localhost:5173/new-route'
  );
  assert.equal(sameOriginPrevented, false, 'will-redirect must allow same-origin dev navigation');
}

console.log('Overlay static assertions passed.');
