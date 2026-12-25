// 서버가 추천 목록을 주는 검색 칸. 커서가 들어온 뒤에 칸이 새 칸으로 바뀌는 화면(한국어 위키백과가 이렇게 한다)에서
// 헛짚던 것과, 같은 화면의 진짜 버그를 놓치던 것을 지킨다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { check, launch } from '../src/index.js';
import { serve } from './serve.js';

const errors = (r) => r.fields.map((f) => f.results.filter((x) => !x.ok && x.level === 'error').map((x) => x.id).sort());

test('추천 목록이 있는 검색 칸', { concurrency: 2, timeout: 300000 }, async (t) => {
  const chrome = await launch();
  const server = await serve();
  t.after(async () => { await chrome.close(); await server.close(); });
  for (const [what, query, expected] of [
    ['번호와 순서가 물을 때마다 다른 목록은 통과한다', '', []],
    ['같은 목록에서 조합 중인 Enter 에 움직이면 걸린다', '?bug', ['ja', 'ko']],
    ['치기 직전에 칸이 바뀌는 화면은 통과한다', '?lazy=40', []],
    ['칸이 한참 뒤에 바뀌어도 통과한다', '?lazy=400', []],
    ['바뀐 칸이 조합 중인 Enter 에 움직이면 걸린다', '?lazy=60&bug', ['ja', 'ko']],
    ['바뀐 칸이 조합 중인 쉼표에 태그를 만들면 걸린다', '?lazy=60&tag&bug', ['ja', 'ko', 'split']],
    ['칠 때마다 칸을 새로 만들면 걸린다', '?remount', ['typing']],
  ]) t.test(what, async () => {
    const r = await check(server.url(`typeahead/search.html${query}`), { chrome });
    assert.deepEqual(errors(r), [expected]);
    // 칸을 잃어버려 거의 보지 않고 통과한 것이 아닌지
    if (!expected.length) assert.ok(r.fields[0].enter && r.fields[0].results.some((x) => x.id === 'ko'), JSON.stringify(r.fields[0]));
  });
});
