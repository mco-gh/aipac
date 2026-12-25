// PreToolUse hook: the user must approve any change to the tests, or to what runs and guards them.
// For shell commands this is a best-effort text check: it catches the usual ways
// to change a file, not a script that hides which file it writes.
const fs = require('fs');
const path = require('path');

const PROTECTED_FILE = /^(tests\/|playwright\.config\.js$|package(-lock)?\.json$|\.claude\/(hooks\/|settings(\.local)?\.json$))/i;

// The same files as they appear inside a shell command.
const MENTION = String.raw`(\btests(\/|(?=["'\s;&|)]|$))|\.spec\.js|playwright\.config|\bpackage(-lock)?\.json|\.claude\/(hooks|settings))`;
const REDIRECT_TO_TEST = new RegExp(String.raw`>\|?\s*["']?[^\s"';&|<>]*${MENTION}`, 'i');
const WRITES = new RegExp([
  String.raw`\b(sed|perl|ruby)\b[^|;&]*\s-\w*i`,
  String.raw`(^|[\s;&|(/])(rm|mv|cp|tee|touch|truncate|ln|rsync|patch|dd|unlink|install)\s`,
  String.raw`\bgit\s+(-C\s+\S+\s+)?(checkout|restore|reset|apply|clean|rm|mv|stash)\b`,
  String.raw`\b(python3?|node|ruby|perl|deno|bun)\b[^|;&]*(\s-\w*[ce]\b|<<|\s-(\s|$))`,
  String.raw`\bfind\b.*\s-(delete|exec)\b`,
  String.raw`\bprettier\b.*(--write|\s-w\b)`,
].join('|'), 'im');
const EDITS_PACKAGE = /\bnpm\s+pkg\s+(set|delete)\b/i;
const DISCARDS_EVERYTHING = /\bgit\s+(-C\s+\S+\s+)?(reset\s+.*--hard|clean\s+-\w*f|(checkout|restore)\s+(--\s+)?\.(\s|$))/i;

function projectRoot(file) {
  for (let dir = path.dirname(file); dir !== path.dirname(dir); dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, 'playwright.config.js'))) return dir;
  }
  return path.resolve(__dirname, '../..');
}

function reasonToAsk({ tool_name: tool, tool_input: input = {}, cwd = process.cwd() }) {
  if (tool === 'Bash') {
    const command = input.command ?? '';
    if (DISCARDS_EVERYTHING.test(command)) return 'This command can discard changes to the tests.';
    if (EDITS_PACKAGE.test(command) || REDIRECT_TO_TEST.test(command) || (new RegExp(MENTION, 'i').test(command) && WRITES.test(command))) {
      return 'This command looks like it changes the tests or their setup.';
    }
    return null;
  }
  const target = input.file_path ?? input.notebook_path;
  if (!target) return null;
  const file = path.resolve(cwd, target);
  const relative = path.relative(projectRoot(file), file).split(path.sep).join('/');
  return PROTECTED_FILE.test(relative) ? `Claude wants to change ${relative}, which is part of the tests or their setup.` : null;
}

const reason = reasonToAsk(JSON.parse(fs.readFileSync(0, 'utf8')));
if (reason) {
  console.log(JSON.stringify({
    hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: reason },
  }));
}
