// 정답이 적힌 문제집을 풀어 보고 놓친 버그와 잘못 짚은 화면을 센다.
// 정답은 셋이다: bug(버그 있음), ok(멀쩡함), stuck(볼 수 없는 화면. 통과라고 하면 안 된다).
//   npm run bench                      전체
//   npm run bench -- unseen            다른 문제집
//   npm run bench -- bench tag- late   이름에 이 글자가 든 것만
//   npm run bench -- review ok --times 5   정답이 ok 인 것만 다섯 번씩. 났다 안 났다 하는 잘못을 센다
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { check, launch } from '../src/index.js';
import { serve } from './serve.js';

const { values: { times }, positionals: [set = 'bench', ...only] } = parseArgs({ allowPositionals: true, options: { times: { type: 'string', default: '1' } } });
const answers = JSON.parse(readFileSync(new URL(`./pages/${set}/answers.json`, import.meta.url)))
  .filter((a) => !only.length || only.some((w) => a.expect === w || a.page.includes(w)));
const server = await serve();
const chrome = await launch();
const rows = [];
const started = Date.now();
const queue = Array.from({ length: Number(times) }, () => answers).flat();
await Promise.all(Array.from({ length: 3 }, async () => {
  for (let a; (a = queue.shift());) {
    const t = Date.now();
    try {
      const r = await check(server.url(a.path ?? `${set}/${a.page}.html`), { chrome, ...a.options });
      const found = r.fields.flatMap((f) => f.results.filter((x) => !x.ok && x.level === 'error').map((x) => x.id));
      rows.push({ ...a, said: found.length ? 'bug' : r.ok ? 'ok' : 'stuck', found, ms: Date.now() - t, notes: r.fields.length ? r.fields.map((f) => f.skipped).filter(Boolean) : ['no fields found'] });
    } catch (e) { rows.push({ ...a, said: 'stuck', found: [], ms: Date.now() - t, notes: [e.message] }); }
  }
}));
await chrome.close();
await server.close();

const name = (r) => `${r.page}${r.found.length ? `  [${r.found.join(', ')}]` : ''}${r.notes.length ? `  (${r.notes.join('; ')})` : ''}`;
const print = (title, list) => {
  console.log(`${title}: ${list.length}`);
  for (const line of new Set(list.map(name))) { const n = list.filter((r) => name(r) === line).length; console.log(`  ${line}${n > 1 ? `  x${n}` : ''}`); }
};
const bugs = rows.filter((r) => r.expect === 'bug');
const fine = rows.filter((r) => r.expect === 'ok');
const missed = bugs.filter((r) => r.said === 'ok');
const alarms = rows.filter((r) => r.expect !== 'bug' && r.said === 'bug');
const failed = rows.filter((r) => r.said === 'stuck' && r.expect !== 'stuck');
const passed = rows.filter((r) => r.said === 'ok' && r.expect === 'stuck');
print('Found bugs', bugs.filter((r) => r.said === 'bug'));
print('MISSED BUGS', missed);
print('FALSE ALARMS', alarms);
if (failed.length) print('COULD NOT CHECK', failed);
if (passed.length) print('PASSED A PAGE THAT CANNOT BE CHECKED', passed);
const right = rows.filter((r) => r.said === r.expect).length;
console.log(`\n${set}: ${right}/${rows.length} right. Missed ${missed.length} of ${bugs.length} bugs, ${alarms.length} false alarms on ${fine.length} correct pages. ${Math.round((Date.now() - started) / 1000)}s, middle page ${(rows.map((r) => r.ms).sort((a, b) => a - b)[rows.length >> 1] / 1000).toFixed(1)}s, slowest ${rows.reduce((a, b) => (a.ms > b.ms ? a : b)).page} ${Math.round(Math.max(...rows.map((r) => r.ms)) / 1000)}s.`);
process.exitCode = right === rows.length ? 0 : 1;
