// Prints the GitHub release notes for a version, taken from CHANGELOG.md.
// Usage: node scripts/release-notes.mjs <version> [previous tag]
import { readFileSync } from 'node:fs';

const [version, previousTag] = process.argv.slice(2);
const repo = 'https://github.com/Rabin-p/shopify-cart-broadcast';
const lines = readFileSync(new URL('../CHANGELOG.md', import.meta.url), 'utf8').split(/\r?\n/);

const start = lines.findIndex((l) => l.startsWith('## ') && l.split(' ')[1] === version);
if (start === -1) {
  console.error(`CHANGELOG.md has no "## ${version}" section`);
  process.exit(1);
}
const length = lines.slice(start + 1).findIndex((l) => l.startsWith('## '));
const section = lines.slice(start + 1, length === -1 ? undefined : start + 1 + length);

// GitHub shows line breaks inside a paragraph as real breaks, so undo the changelog's wrapping
const notes = [];
let inCode = false;
for (const line of section) {
  const fence = line.trim().startsWith('```');
  const previous = notes.at(-1);
  const startsBlock = /^\s*([-*+] |\d+\. |#|>|\||```|$)/.test(line);
  if (!inCode && !startsBlock && previous && !/^(#|\s*```)/.test(previous)) {
    notes[notes.length - 1] = `${previous} ${line.trim()}`;
  } else {
    notes.push(line);
  }
  if (fence) inCode = !inCode;
}

console.log(`${notes.join('\n').trim()}

### Install
\`\`\`
npm i shopify-cart-broadcast@${version}
\`\`\`
\`\`\`html
<script src="https://cdn.jsdelivr.net/npm/shopify-cart-broadcast@${version.split('.')[0]}"></script>
\`\`\`

**Full changelog:** ${previousTag ? `${repo}/compare/${previousTag}...v${version}` : `${repo}/blob/v${version}/CHANGELOG.md`}`);
