// 받은 입력 신호(누른 키, 조합 시작과 끝)를 화면에 적어 보여 주는 곳. 편집기 연습 화면에 흔하다.
// 한글은 신호의 수와 종류가 달라 그 기록이 늘 다르다. 그것을 버그라고 하던 것과, 그런 화면의 진짜 버그를 놓치지 않는 것을 지킨다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { check, launch } from '../src/index.js';
import { serve } from './serve.js';

const errors = (r) => r.fields[0].results.filter((x) => !x.ok && x.level === 'error').map((x) => x.id).sort();

test('입력 신호를 적어 보여 주는 화면', { concurrency: 2, timeout: 300000 }, async (t) => {
  const chrome = await launch();
  const server = await serve();
  t.after(async () => { await chrome.close(); await server.close(); });
  for (const [what, query, expected] of [
    ['마지막 열 개만 적는 창은 통과한다', '?last=10', []],
    ['처음부터 다 적는 창은 통과한다', '', []],
    ['줄마다 요소 하나인 기록도 통과한다', '?as=list&last=8', []],
    ['늘어나기만 하는 목록도 통과한다', '?as=list', []],
    ['읽기만 하는 칸에 적어도 통과한다', '?as=textarea&last=10', []],
    ['글이 바뀐 신호만 적어도 통과한다', '?only=input&last=6', []],
    ['기록 창이 있어도 조합 중인 Enter 에 보내면 걸린다', '?last=10&bug', ['ja', 'ko']],
    ['기록과 메시지가 같은 모양의 목록이어도 걸린다', '?as=list&bug', ['ja', 'ko']],
    ['기록 창이 있어도 조합 중인 Backspace 에 옆 글이 지워지면 걸린다', '?last=10&bug=erase', ['erase']],
    ['같은 모양의 목록에서 지워져도 걸린다', '?as=list&last=8&bug=erase', ['erase']],
  ]) t.test(what, async () => {
    const r = await check(server.url(`signals/log.html${query}`), { chrome, selector: '#t' });
    assert.deepEqual(errors(r), expected);
    // 거의 보지 않고 통과한 것이 아닌지
    assert.ok(r.fields[0].enter && r.fields[0].results.some((x) => x.id === 'erase'), JSON.stringify(r.fields[0]));
  });
});
