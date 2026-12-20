import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

const appSource = await fs.readFile(new URL('../src/App.tsx', import.meta.url), 'utf8');
const headerActionsSource = await fs.readFile(new URL('../src/ui/header/HeaderActions.tsx', import.meta.url), 'utf8');

assert.match(appSource, /const openConfiguration = useCallback\(\(\) => \{\s*setSettingsOpen\(true\);\s*\}, \[\]\);/);
assert.match(appSource, /onClick=\{openConfiguration\}/);
assert.doesNotMatch(
  appSource,
  /onClick=\{\(\) => \{\s*setSettingsOpen\(true\);\s*void loadAgentActivity\(\);\s*\}\}/,
);

const configurationButtons = [...headerActionsSource.matchAll(/<button(?=[^>]*aria-label=\{label\})[^>]*>[\s\S]*?<\/button>/g)];
assert.equal(configurationButtons.length, 1, 'the responsive header exposes one Configuration action');
assert.match(configurationButtons[0][0], /type="button"/);
assert.doesNotMatch(configurationButtons[0][0], /\bdisabled=/);
assert.doesNotMatch(appSource, /loadAgentActivity|api\/agent\/activity/);

const settingsStart = appSource.indexOf('{settingsOpen && (');
assert.notEqual(settingsStart, -1, 'configuration UI must be rendered from local state');
const settingsSource = appSource.slice(settingsStart, settingsStart + 1200);
assert.match(settingsSource, /role="dialog"/);
assert.match(settingsSource, /aria-modal="true"/);
assert.match(settingsSource, /aria-labelledby="configuration-title"/);
assert.doesNotMatch(settingsSource, /onMouseDown=\{\(\) => \{/);

const openConfigurationHandler = appSource.match(/const openConfiguration = useCallback\(\(\) => \{[\s\S]*?\}, \[\]\);/);
assert.ok(openConfigurationHandler);
assert.doesNotMatch(openConfigurationHandler[0], /fetch\(|sendMessage|provider|refusal|blocked|confirmation/i);

console.log(JSON.stringify({
  configurationAction: true,
  localOpenHandler: true,
  busyStateIndependent: true,
  removedAgentActivityDecoupled: true,
  stableBackdrop: true,
}));
