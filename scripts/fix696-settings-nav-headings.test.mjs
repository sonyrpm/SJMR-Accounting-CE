// Settings navigation follows the approved grouped workspace on desktop and phones.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const workspace = readFileSync('src/components/settings-workspace.tsx', 'utf8');
const shell = readFileSync('src/components/app-shell.tsx', 'utf8');
const css = readFileSync('src/styles.css', 'utf8');

test('the app presents one Settings entry and existing configuration routes share the workspace', () => {
  assert.match(shell, /g\.title === "Administration"\) return \{[^\n]*title: "Settings", single: true/);
  assert.match(shell, /settingsSectionForRoute\(pathname, routeHash\)/);
  assert.match(shell, /<SettingsWorkspace entries=\{settingsEntries\} section=\{settingsRoute\.id\}/);
  assert.match(workspace, /<Link to=\{entry\.path\} activeOptions=\{\{ includeHash: true \}\} hash=\{anchor \|\| entry\.hash \|\| ""\}/);
});

test('desktop and mobile share the area navigation and expose the active destination', () => {
  assert.match(workspace, /aria-label="Settings sections"/);
  assert.match(workspace, /aria-label="Settings groups"/);
  assert.match(workspace, /Back to \$\{home \? "Settings"/);
  assert.match(workspace, /const current = active \? "page" : undefined/);
  assert.match(workspace, /<details[^\n]*open=\{expanded\}/);
  assert.match(workspace, /event\.target\.closest\("a, button"\)/);
  assert.match(css, /\.settings-workspace-nav\[aria-current=page\]/);
  assert.match(css, /@media print\{\.settings-workspace\{display:block\}\}/);
});
