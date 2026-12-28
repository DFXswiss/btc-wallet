const assert = require('node:assert/strict');
const { readdirSync, readFileSync } = require('node:fs');
const { join } = require('node:path');

// The Sentry server is retired. Every workflow step that still passes the Sentry
// variables must also disable the upload, or sentry-cli fails the release build.

const WORKFLOWS = join(__dirname, '../../.github/workflows');

const indentOf = line => line.length - line.trimStart().length;

/** Every `env:` block of a workflow, read by indentation without a YAML dependency. */
function envBlocks(file) {
  const lines = readFileSync(join(WORKFLOWS, file), 'utf8').split('\n');
  const blocks = [];
  let stepName = '(no step)';
  lines.forEach((line, i) => {
    const name = line.match(/^\s*- name:\s*(.+?)\s*$/);
    if (name) stepName = name[1];
    if (line.trim() !== 'env:') return;
    const envIndent = indentOf(line);
    const entries = [];
    for (let j = i + 1; j < lines.length; j++) {
      const entry = lines[j];
      if (!entry.trim() || entry.trim().startsWith('#')) continue;
      if (indentOf(entry) <= envIndent) break;
      entries.push(entry.trim());
    }
    blocks.push({ file, step: stepName, entries });
  });
  return blocks;
}

const workflowFiles = readdirSync(WORKFLOWS).filter(f => f.endsWith('.yml'));
const sentryBlocks = workflowFiles.flatMap(envBlocks).filter(block => block.entries.some(entry => entry.startsWith('SENTRY_AUTH_TOKEN:')));

it('finds every known step that passes the Sentry variables', () => {
  const found = sentryBlocks.map(block => `${block.file}: ${block.step}`);
  for (const step of [
    'release.yml: Build + upload to TestFlight + stage listing',
    'release.yml: Build attested AAB + upload to Play internal + stage listing',
    'deploy-develop.yml: Build signed release APK (.env.prd)',
    'build-release-apk.yml: Build',
  ]) {
    assert.ok(found.includes(step), `missing ${step}; found: ${found.join(' | ')}`);
  }
});

it('disables the Sentry upload wherever the Sentry variables are passed', () => {
  for (const block of sentryBlocks) {
    assert.ok(
      block.entries.some(entry => /^SENTRY_DISABLE_AUTO_UPLOAD:\s*(['"])true\1$/.test(entry)),
      `${block.file}: ${block.step} passes SENTRY_AUTH_TOKEN without SENTRY_DISABLE_AUTO_UPLOAD: 'true'`,
    );
  }
});
