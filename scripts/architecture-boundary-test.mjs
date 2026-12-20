import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const projectRoot = process.cwd();
const sourceExtensions = /\.(?:cjs|js|jsx|mjs|py|ts|tsx)$/;
const appSource = fs.readFileSync(path.join(projectRoot, 'src', 'App.tsx'), 'utf8');
const codingControllerSource = fs.readFileSync(path.join(projectRoot, 'src', 'features', 'coding', 'useCodingAgentController.ts'), 'utf8');
const codingPageSource = fs.readFileSync(path.join(projectRoot, 'src', 'features', 'coding', 'CodingAgentPage.tsx'), 'utf8');
const codingTransportSource = fs.readFileSync(path.join(projectRoot, 'src', 'features', 'coding', 'codingTransport.ts'), 'utf8');
const workspaceDockSource = fs.readFileSync(path.join(projectRoot, 'src', 'features', 'coding', 'workspace', 'layout', 'WorkspaceDock.tsx'), 'utf8');
const meetingControllerSource = fs.readFileSync(path.join(projectRoot, 'src', 'features', 'meeting', 'useMeetingAssistantController.ts'), 'utf8');
const meetingSttSegmentProcessorSource = fs.readFileSync(path.join(projectRoot, 'src', 'features', 'meeting', 'meetingSttSegmentProcessor.ts'), 'utf8');
const meetingSttRetrySource = fs.readFileSync(path.join(projectRoot, 'src', 'features', 'meeting', 'meetingSttRetry.ts'), 'utf8');
const meetingPageSource = fs.readFileSync(path.join(projectRoot, 'src', 'features', 'meeting', 'MeetingAssistantPage.tsx'), 'utf8');
const meetingTransportSource = fs.readFileSync(path.join(projectRoot, 'src', 'features', 'meeting', 'meetingTransport.ts'), 'utf8');
const providerSelectionSource = fs.readFileSync(path.join(projectRoot, 'src', 'features', 'provider-selection', 'useAgentProviderSelection.ts'), 'utf8');
const modeControlsSource = fs.readFileSync(path.join(projectRoot, 'src', 'ui', 'header', 'ModeControls.tsx'), 'utf8');
const screenReaderSource = fs.readFileSync(path.join(projectRoot, 'src', 'features', 'screen-reading', 'useScreenReader.ts'), 'utf8');
const agentRoots = Object.freeze({
  coding: [
    'src/features/coding',
    'electron/coding-pipeline',
    'electron/databaseDiscovery.cjs',
    'electron/developerAgent.cjs',
    'electron/developerBenchmark.cjs',
    'electron/developerContext.cjs',
    'electron/developerFiles.cjs',
    'electron/developerIndex.cjs',
    'server/src/coding_provider.py',
    'server/src/coding_websocket.py',
  ],
  meeting: [
    'src/features/meeting',
    'src/audio/sttService.ts',
    'src/audio/sttTypes.ts',
    'server/src/stt_service.py',
  ],
});

const pythonModuleOwners = new Map([
  ['coding_provider', 'coding'],
  ['coding_websocket', 'coding'],
  ['stt_service', 'meeting'],
]);

function normalizePath(value) {
  return value.split(path.sep).join('/');
}

function ownerForPath(relativePath) {
  const normalized = normalizePath(relativePath).replace(/^\.\//, '');
  for (const [owner, roots] of Object.entries(agentRoots)) {
    if (roots.some((root) => {
      const normalizedRoot = normalizePath(root);
      return normalized === normalizedRoot || normalized.startsWith(`${normalizedRoot}/`);
    })) return owner;
  }
  return null;
}

function collectSourceFiles(directory, root = directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) return collectSourceFiles(entryPath, root);
    if (!sourceExtensions.test(entry.name)) return [];
    return [{
      relativePath: normalizePath(path.relative(projectRoot, entryPath)),
      source: fs.readFileSync(entryPath, 'utf8'),
      root,
    }];
  });
}

function extractModuleSpecifiers(source) {
  const specifiers = new Set();
  const jsImports = /\b(?:from|import|require)\s*\(?\s*['"]([^'"]+)['"]/g;
  const pythonImports = /^\s*(?:from|import)\s+([.\w]+)/gm;
  for (const match of source.matchAll(jsImports)) specifiers.add(match[1]);
  for (const match of source.matchAll(pythonImports)) specifiers.add(match[1]);
  return specifiers;
}

function ownerForImport(importerPath, specifier) {
  const importer = normalizePath(importerPath);
  const aliased = specifier.startsWith('@/') || specifier.startsWith('~/')
    ? `src/${specifier.slice(2)}`
    : specifier;
  if (aliased.startsWith('.')) {
    const resolved = normalizePath(path.relative(projectRoot, path.resolve(projectRoot, path.dirname(importer), aliased)));
    return ownerForPath(resolved);
  }
  return pythonModuleOwners.get(path.basename(aliased)) || null;
}

function findCrossAgentImports(files) {
  const violations = [];
  for (const file of files) {
    const importerOwner = ownerForPath(file.relativePath);
    if (!importerOwner) continue;
    for (const specifier of extractModuleSpecifiers(file.source)) {
      const importedOwner = ownerForImport(file.relativePath, specifier);
      if (importedOwner && importedOwner !== importerOwner) {
        violations.push(
          `${file.relativePath} (${importerOwner}) imports "${specifier}" owned by ${importedOwner}`,
        );
      }
    }
  }
  return violations;
}

const fixtureViolations = findCrossAgentImports([{
  relativePath: 'src/features/coding/test-fixture.ts',
  source: "import { useMeetingAssistantController } from '../meeting/useMeetingAssistantController';",
}]);
assert.equal(fixtureViolations.length, 1, 'The boundary checker must detect a cross-feature import.');
const codingMeetingFixtureViolations = findCrossAgentImports([
  {
    relativePath: 'src/features/coding/test-fixture.ts',
    source: "import { useMeetingAssistantController } from '../meeting/useMeetingAssistantController';",
  },
  {
    relativePath: 'src/features/meeting/test-fixture.ts',
    source: "import { CodingAgentPage } from '../coding/CodingAgentPage';",
  },
]);
assert.equal(codingMeetingFixtureViolations.length, 2, 'The boundary checker must reject imports between Coding and Meeting.');
assert.doesNotMatch(modeControlsSource, /AI Assistant|General/, 'Removed modes must not appear in the application mode selector.');
assert.doesNotMatch(appSource, /AssistantAgentPage|GeneralAgentPage|features\/assistant|features\/general/, 'App composition must not import or route to removed modes.');
assert.equal(fs.existsSync(path.join(projectRoot, 'src', 'features', 'assistant', 'AssistantAgentPage.tsx')), false, 'Assistant page source must be removed.');
assert.equal(fs.existsSync(path.join(projectRoot, 'src', 'features', 'general', 'GeneralAgentPage.tsx')), false, 'General page source must be removed.');
assert.equal(fs.existsSync(path.join(projectRoot, 'electron', 'generalAgent.cjs')), false, 'General Electron service must be removed.');
assert.equal(fs.existsSync(path.join(projectRoot, 'php-backend', 'controllers', 'AiController.php')), false, 'The standalone PHP AI Assistant API example must be removed.');
assert.doesNotMatch(workspaceDockSource, /\/general|mode:\s*['"]general|side question/i, 'Coding dock must not dispatch or present the removed General side-question feature.');
assert.match(meetingPageSource, /useMeetingAssistantController\(/, 'The Meeting Assistant page must own its controller lifecycle.');
assert.doesNotMatch(appSource, /useMeetingAssistantController/, 'App composition must not construct the Meeting Assistant controller.');
assert.match(
  meetingControllerSource,
  /const sendQuestion = async[\s\S]*transport\.send\([\s\S]*buildChatRequest\(/,
  'Meeting questions must use the Meeting-owned transport and request builder.',
);
assert.match(meetingTransportSource, /agent: 'meeting'/, 'Meeting transport must identify its own agent endpoint.');
assert.match(meetingPageSource, /<MeetingAssistantWorkspace \{\.\.\.workspace\} \/>/, 'Meeting must have a feature-owned page boundary.');
assert.match(appSource, /appMode === 'meeting'/, 'Meeting must have an independent application page route.');
assert.match(appSource, /requestContext=\{meetingRequestContext\}/, 'App must provide Meeting context through its typed feature-owned request contract.');
assert.match(meetingPageSource, /buildMeetingChatRequest\(requestContext/, 'Meeting prompt construction must stay in the Meeting feature.');
assert.match(meetingPageSource, /useAgentProviderSelection\('meeting'/, 'Meeting must retain its own provider selection.');
assert.match(providerSelectionSource, /ai-help-agent-provider-selection:\$\{agentId\}/, 'Meeting provider preference must remain separately persisted.');
assert.match(providerSelectionSource, /provider\.enabled && provider\.hasApiKey/, 'Agent provider preferences must reject disabled or unconfigured provider instances.');
assert.match(meetingPageSource, /useScreenReader\(\{[\s\S]*storageKey: 'meeting-screen-reading-enabled'/, 'Meeting must own its independent screen-reading preference.');
assert.match(screenReaderSource, /if \(enabled && !disabled && event\.ctrlKey/, 'Inactive feature pages must not intercept screen-reading shortcuts.');
assert.doesNotMatch(
  appSource,
  /transcribeAudioSegment|MediaRecorder|getUserMedia|segmentProcessorRef|captureSessionIdRef|pendingPartialQuestionRef|const (?:start|stop)MeetingCapture|const requestMeetingAudioStream/,
  'Meeting capture, segmentation, and STT lifecycle must stay in the Meeting controller.',
);
assert.doesNotMatch(
  appSource,
  /const \[(?:meetingAudioMode|meetingMenuOpen|microphoneDevices|microphoneUnavailable|transcriptOpen|isRecording|isTranscribing|audioSourceLabel|audioLevel|audioStatus|systemAudioStatus|microphoneStatus|pipelineStatus|liveTranscript|transcripts|transcriptSearch),/,
  'Meeting-owned capture, transcript, and pipeline state must not drift back into App.',
);
assert.doesNotMatch(
  appSource,
  /CodingAgentTransport|developerSocket|codingWebSocket|proposal_ready|awaiting_approval|developer\.readFiles|developer\.applyPatch|developer\.verify|const \[(?:developerMessages|developerInput|developerStreaming|developerProposal|developerActivity|codingMessages|codingInput|codingProposal),/,
  'Coding Agent transport, state, and proposal lifecycle must stay in the Coding feature.',
);
assert.match(codingPageSource, /useCodingAgentController\(/, 'The Coding Agent page must own its controller lifecycle.');
assert.doesNotMatch(codingPageSource, /AgentProviderSelect|useAgentProviderSelection\(/, 'Coding must use the globally active provider, not keep a per-agent selection.');
assert.doesNotMatch(codingControllerSource, /providerId:\s*string\s*\|\s*null/, 'Coding requests must not capture a stale per-agent provider instance.');
assert.doesNotMatch(
  codingControllerSource,
  /inspectDeveloperDatabase/,
  'Database questions must use the owned Coding transport and task-state pipeline, not a renderer-side fast path.',
);
assert.doesNotMatch(codingTransportSource, /scope:\s*turn\.scope,[\s\S]{0,100}providerId/, 'Coding transport must leave provider resolution to the global backend registry.');
assert.doesNotMatch(appSource, /useCodingAgentController/, 'App composition must not construct the Coding Agent controller.');
assert.match(codingControllerSource, /new CodingAgentTransport\(\)/, 'Coding Agent must own its transport lifecycle.');
assert.match(meetingSttSegmentProcessorSource, /transcribeMeetingSegmentWithRetry\(/, 'Meeting STT retries must stay in the Meeting-owned STT processor.');
assert.match(meetingSttRetrySource, /return await transcribe\(request\)/, 'Meeting retries must retry the STT request only.');
assert.doesNotMatch(meetingSttRetrySource, /sendQuestion|MeetingAgentTransport/, 'Meeting STT retry logic must not replay AI answer requests.');
assert.match(meetingPageSource, /controllerActions\.clearMeetingHistory\(\);\s*onClearHistory\(\)/, 'Clearing Meeting history must clear feature-owned state through its page boundary.');
assert.match(appSource, /previous\.filter\(\(session\) => session\.mode !== 'meeting'\)/, 'Clearing Meeting history must retain other agents\' shared history.');
assert.match(meetingControllerSource, /const \[meetingAudioMode, setMeetingAudioMode\]/, 'Meeting Assistant must own audio source state.');
assert.match(meetingControllerSource, /MediaRecorder|getUserMedia|captureSessionIdRef/, 'Meeting Assistant must own capture and segmentation state.');

const sourceFiles = Object.values(agentRoots).flat().flatMap((root) => {
  const absolute = path.resolve(projectRoot, root);
  if (fs.existsSync(absolute) && fs.statSync(absolute).isDirectory()) {
    return collectSourceFiles(absolute);
  }
  if (fs.existsSync(absolute) && fs.statSync(absolute).isFile()) {
    return [{
      relativePath: normalizePath(path.relative(projectRoot, absolute)),
      source: fs.readFileSync(absolute, 'utf8'),
    }];
  }
  return [];
});

const violations = findCrossAgentImports(sourceFiles);
if (violations.length > 0) {
  console.error('Architecture boundary violations found:');
  for (const violation of violations) console.error(`- ${violation}`);
  process.exit(1);
}

console.log('Architecture boundary test passed (cross-agent module imports are isolated).');
