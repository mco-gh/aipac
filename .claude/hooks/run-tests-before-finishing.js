// Stop hook: Claude can't finish while the app or tests have changed since the last passing run.
// It runs `npm test` itself. Nothing changed = no run, so ordinary questions stay fast.
const { execFileSync, spawnSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const IGNORED = /^(build\/|\.claude\/|\.gitignore$|LICENSE$|NOTICE$|og\.png$|.*\.md$)/;

const input = JSON.parse(fs.readFileSync(0, 'utf8'));
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });

/** The checkout being worked in: a worktree if Claude is in one, otherwise this one. */
function findRoot() {
  try {
    const top = git(input.cwd, 'rev-parse', '--show-toplevel').trim();
    if (fs.existsSync(path.join(top, 'playwright.config.js'))) return top;
  } catch { /* not in a repository */ }
  return path.resolve(__dirname, '../..');
}

const root = findRoot();
const stateFile = path.join(root, '.claude/.test-state/last-run.json');

function fingerprint() {
  const files = git(root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard').split('\0');
  const hash = crypto.createHash('sha256');
  for (const file of [...new Set(files)].filter((f) => f && !IGNORED.test(f)).sort()) {
    const full = path.join(root, file);
    hash.update(`${file}\0`).update(fs.statSync(full, { throwIfNoEntry: false })?.isFile() ? fs.readFileSync(full) : 'not a file').update('\0');
  }
  return hash.digest('hex');
}

function finish(output) {
  if (output) console.log(JSON.stringify(output));
  process.exit(0);
}

const now = fingerprint();
let last = {};
try { last = JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { /* first run */ }

if (last.passed === now) finish();
// Already sent back once and nothing changed since: let Claude stop, but tell the user.
if (input.stop_hook_active && last.failed === now) {
  finish({ systemMessage: 'npm test is still failing. Claude stopped without fixing it.' });
}

const save = (state) => {
  fs.mkdirSync(path.dirname(stateFile), { recursive: true });
  fs.writeFileSync(stateFile, JSON.stringify(state));
};

const run = spawnSync('npm', ['test'], {
  cwd: root, encoding: 'utf8', timeout: 150_000, env: { ...process.env, FORCE_COLOR: '0' },
});

if (run.status === 0) {
  save({ passed: now });
  finish();
}
save({ failed: now });
const output = `${run.stdout ?? ''}${run.stderr ?? ''}${run.error ?? ''}`.slice(-6000);
finish({
  decision: 'block',
  reason: `npm test failed, so this work isn't finished. Fix the app, not the tests. If a test itself is out of date, `
    + `explain why and ask the user before changing it. If Playwright isn't installed, run: npm ci && npx playwright install chromium\n\n${output}`,
});
