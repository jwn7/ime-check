#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { check } from '../src/index.js';

const HELP = `ime-check <url> [options]

Opens the page in a real Chrome, types Korean into every text field the way an
IME does, and reports where the app breaks.

  --selector <css>   only check fields that match
  --click <css>      click this first (repeatable), e.g. to open a dialog
  --text <text>      text to type (default: 안녕하세요)
  --max <n>          check at most n fields (default: 10)
  --allow-writes     let POST, PUT, PATCH and DELETE through on non-local sites
  --strict           treat warnings (older Safari) as problems
  --json             print the full result as JSON

Exit code: 0 no problems, 1 problems found, 2 could not check (page did not open or
stopped answering, or no field could be used).`;

const short = (v) => { const s = JSON.stringify(v); return s.length > 90 ? `${s.slice(0, 87)}...` : s; };
// 긴 화면 글은 달라진 곳 둘레만 보여 준다.
const around = (a, b) => {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length + b.length < 120) return [a, b];
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  const cut = (s) => `${i > 15 ? '…' : ''}${s.slice(Math.max(0, i - 15), i + 50)}`;
  return [cut(a), cut(b)];
};
const NAMES = {
  value: 'field value', opened: 'new windows', shown: 'field is visible', page: 'page text', pieces: 'where the typed text shows up', others: 'other fields', focus: 'focus', went: 'focus', controls: 'buttons and fields', marks: 'highlighted or open items',
  submits: 'form submits', url: 'address', requests: 'write requests', sent: 'last write request', interrupted: 'times composition was cut off',
};
// 어느 키 모양으로 보냈을 때 달랐는지 한 줄로 말한다.
const SHAPES = { 'mac-chrome': 'macOS Chrome', 'windows-chrome': 'Windows Chrome', 'old-safari': 'older Safari' };
const where = ({ platforms, notSeenOn = [] }) => {
  if (platforms.includes('any')) return 'Seen while composing alone. No key that differs between platforms was involved.';
  const on = `Seen with the ${platforms.map((p) => SHAPES[p]).join(' and the ')} key order`;
  if (notSeenOn.length) return `${on}; not with the ${notSeenOn.map((p) => SHAPES[p]).join(' or the ')} one.`;
  return `${on}.${platforms.length > 1 ? '' : ' No other key order was tried for this check.'}`;
};

try {
  const { values: v, positionals: [url] } = parseArgs({
    allowPositionals: true,
    options: {
      selector: { type: 'string' }, click: { type: 'string', multiple: true }, text: { type: 'string' }, max: { type: 'string' },
      'allow-writes': { type: 'boolean' }, json: { type: 'boolean' }, strict: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    },
  });
  if (v.max && !(Number(v.max) >= 1)) throw new Error('--max needs a number of 1 or more.');
  if (v.help || !url) { console.log(HELP); process.exit(v.help ? 0 : 2); }
  const r = await check(/^[a-z]+:/i.test(url) && !/^localhost:/i.test(url) ? url : `http://${url}`, {
    ...(v.selector && { selector: v.selector }), ...(v.click && { click: v.click }), ...(v.text && { text: v.text }),
    ...(v.max && { max: Number(v.max) }), ...(v.strict && { strict: true }), ...(v['allow-writes'] && { allowWrites: true }),
  });
  if (v.json) console.log(JSON.stringify(r, null, 2));
  else {
    for (const f of r.fields) {
      const bad = f.results.filter((x) => !x.ok);
      console.log(`${f.skipped ? '-' : bad.some((x) => x.level === 'error') ? '✗' : bad.length ? '!' : '✓'} ${f.field}${f.skipped ? `  skipped: ${f.skipped}` : f.note ? `  (${f.note})` : f.enter ? '' : f.unstable || f.routine ? '  (Enter changed nothing that could be compared)' : '  (no change seen after Enter)'}`);
      for (const b of bad) {
        console.log(`    ${b.level} ${b.id}: ${b.message}`);
        console.log(`      typed: ${b.typed}`);
        console.log(`      seen in ${b.seen.tries} of ${b.seen.of} tries`);
        console.log(`      ${where(b)}`);
        for (const [k, c] of Object.entries(b.changed)) {
          const [e, a] = around(c.expected, c.actual);
          console.log(`      ${NAMES[k] ?? k}: expected ${short(e)}, got ${short(a)}`);
        }
        console.log(`      fix: ${b.fix}`);
      }
      if (f.unstable) console.log(`    note: ${f.unstable.map((k) => NAMES[k] ?? k).join(', ')} changes by itself or from visit to visit on this page. The parts that did were left out, the rest was compared`);
      if (f.routine) console.log('    note: write requests that are also sent while typing were not counted');
      for (const [id, { seen, changed }] of Object.entries(f.once ?? {})) console.log(`    note: ${id}: ${Object.keys(changed).map((k) => NAMES[k] ?? k).join(', ')} was different in ${seen.tries} of ${seen.of} tries. Not counted as a problem, but a bug that comes and goes looks like this`);
    }
    const found = r.fields.flatMap((f) => f.results).filter((x) => !x.ok);
    const n = found.filter((x) => x.level === 'error').length;
    const w = found.length - n;
    if (r.unfinished) console.log(`note: this page never finished loading${r.unfinished.length ? ` (still waiting for ${r.unfinished.slice(0, 3).join(', ')})` : ''}. It was checked as it was`);
    if (r.unchecked.length) console.log(`note: ${r.unchecked.length} field${r.unchecked.length === 1 ? ' of a type' : 's of types'} this tool does not check: ${r.unchecked.map((f) => `${f.field} (${f.type})`).join(', ')}`);
    if (!r.fields.length) console.log(`No text fields ${r.unchecked.length ? 'that can be checked' : 'found'}. Use --click to open the part of the page that has one.`);
    else console.log(`\n${r.checked} field${r.checked === 1 ? '' : 's'} checked, ${r.skipped ? `${r.skipped} skipped, ` : ''}${n} problem${n === 1 ? '' : 's'}${w ? `, ${w} warning${w > 1 ? 's' : ''}` : ''}${r.left ? `, ${r.left} more not checked (--max)` : ''}${r.unchecked.length ? `, ${r.unchecked.length} not checked (type)` : ''}`);
  }
  if (r.fields.length && !r.checked && !v.json) console.log('Nothing could be checked, so this does not count as a pass.');
  // 문제를 찾았으면 1. 찾지 못했는데 못 본 칸 때문에 통과도 아니면 2.
  process.exitCode = r.ok ? 0 : r.fields.some((f) => f.results.some((x) => !x.ok && (x.level === 'error' || v.strict))) ? 1 : 2;
} catch (e) {
  // --json 으로 불렀으면 못 본 까닭도 JSON 으로 알린다. 받는 쪽이 빈 출력을 읽다 넘어지지 않게 한다.
  if (process.argv.includes('--json')) console.log(JSON.stringify({ ok: false, error: e.message }, null, 2));
  console.error(`ime-check: ${e.message}`);
  process.exitCode = 2;
}
