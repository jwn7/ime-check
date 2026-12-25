// 2026-12-25 검토에서 나온 지적 일곱 가지. 하나씩 다시 생기지 않게 지킨다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { check as run, launch } from '../src/index.js';
import { serve } from './serve.js';

const opt = { concurrency: true };
const slow = { timeout: 120000 };
const errors = (r) => r.fields.map((f) => f.results.filter((x) => !x.ok && x.level === 'error').map((x) => x.id));
const node = (args, env) => new Promise((done) => {
  const p = spawn(process.execPath, args, { env: { ...process.env, ...env } });
  let out = '';
  p.stdout.on('data', (d) => { out += d; });
  p.stderr.on('data', (d) => { out += d; });
  p.on('close', (code) => done({ code, out }));
});
const cli = (...args) => node([fileURLToPath(new URL('../bin/ime-check.js', import.meta.url)), ...args]);
const setup = async (t) => {
  const chrome = await launch();
  const server = await serve();
  t.after(async () => { await chrome.close(); await server.close(); });
  return { chrome, server, check: (page, options) => run(server.url(`review/${page}`), { chrome, ...options }) };
};

test('1. 막아 둔 화면에서는 어느 길로도 서버에 쓰지 않는다', { ...opt, timeout: 300000 }, async (t) => {
  const { server, check } = await setup(t);
  for (const way of ['form', 'form-noopener', 'beacon', 'keepalive', 'ping', 'popup', 'popup-noopener', 'popup-write', 'leave', 'worker', 'nested', 'shared', 'service', 'iframe', 'iframe-worker']) {
    t.test(way, async () => {
      const r = await check(`leak.html?way=${way}&other=${encodeURIComponent(server.other(''))}`, { allowWrites: false });
      assert.deepEqual(server.writes.filter((w) => w.endsWith(`/${way}`) || (way.includes('nested') && w.endsWith('/inner'))), []);
      if (way !== 'leave') assert.equal(r.fields[0].enter, true, 'Enter 에 무언가 일어난 것은 알아야 한다');
      assert.deepEqual(errors(r), [[]]);
    });
  }
});

test('1. 내 컴퓨터가 아닌 주소는 말하지 않아도 막고, 허락하면 보낸다', slow, async (t) => {
  const server = await serve('127.0.0.2').catch(() => null);
  if (!server) { t.skip('127.0.0.2 를 쓸 수 없는 컴퓨터'); return; }
  t.after(() => server.close());
  await run(server.other('review/leak.html?way=form'));
  await run(server.url('redir/review/leak.html?way=form')); // 내 컴퓨터에서 시작해 바깥으로 넘어간 화면
  assert.deepEqual(server.writes, []);
  await run(server.other('review/leak.html?way=form'), { allowWrites: true });
  assert.notDeepEqual(server.writes, []);
});

test('1. 새 창에서 벌어지는 일도 견주고, 연 창은 닫는다', slow, async (t) => {
  const { chrome, check } = await setup(t);
  assert.deepEqual(errors(await check('window-bug.html')), [['ja', 'ko']]);
  assert.equal(await chrome.extras(), 0);
});

test('2. 늦게 움직이는 화면도 끝까지 본다', { ...opt, ...slow }, async (t) => {
  const { check } = await setup(t);
  for (const [name, expected] of [
    ['debounce-bug.html?wait=0', [['stale']]], ['debounce-bug.html?wait=300', [['stale']]], ['debounce-bug.html?wait=1000', [['stale']]],
    ['late-send-bug.html', [['ja', 'ko']]], ['late-send-bug.html?worker', [['ja', 'ko']]],
  ]) t.test(name, async () => { assert.deepEqual(errors(await check(name)), expected); });
});

test('3. 시계가 있어도 나머지 글은 그대로 견준다', { ...opt, ...slow }, async (t) => {
  const { server, check } = await setup(t);
  t.test('글자 수', async () => { assert.deepEqual(errors(await check('clock-count-bug.html')), [['stale']]); });
  t.test('치고 난 뒤에 돌기 시작한 숫자', async () => { assert.deepEqual(errors(await check('ticker-after-ok.html')), [[]]); });
  t.test('주문', async () => {
    const r = await check('clock-order-bug.html');
    assert.equal(r.fields[0].enter, true);
    assert.ok(errors(r)[0].includes('ja'));
  });
  t.test('견주지 못한 것이 있으면 "아무 일도 안 한다"고 말하지 않는다', async () => {
    const { code, out } = await cli(server.url('review/clock-nothing-ok.html'));
    assert.equal(code, 0, out);
    assert.doesNotMatch(out, /no change seen/);
    assert.match(out, /changes by itself/);
  });
});

test('4. 답하지 않는 화면을 끝없이 기다리지 않는다', { ...opt, ...slow }, async (t) => {
  const { server, check, chrome } = await setup(t);
  t.test('답 없는 서버', async () => { await assert.rejects(run(server.url('hang'), { chrome, timeout: 3000 }), /Could not open .*3 s/); });
  t.test('치면 멈추는 화면', async () => {
    const r = await check('loop.html', { timeout: 5000 });
    assert.equal(r.ok, false);
    assert.equal(r.checked, 0);
    assert.match(r.fields[0].skipped, /stopped answering/);
  });
  t.test('글 칸이 없으면 통과가 아니다', async () => {
    const { code, out } = await cli(server.url('review/no-field.html'), '--json');
    assert.equal(code, 2);
    assert.equal(JSON.parse(out).ok, false);
  });
  t.test('건너뛴 칸을 센다', async () => {
    const r = await cli(server.url('review/one-skipped.html'));
    assert.match(r.out, /1 field checked, 1 skipped, 0 problems/);
    assert.equal(r.code, 0);
  });
});

test('5. 다른 주소로 넘어간 화면도 매번 빈 저장소에서 시작한다', { ...opt, ...slow }, async (t) => {
  const { server, chrome } = await setup(t);
  for (const path of ['redir/review/draft-ok.html', 'review/hop.html?review/draft-ok.html']) {
    t.test(path, async () => { assert.deepEqual(errors(await run(server.url(path), { chrome })), [[]]); });
  }
});

test('6. 헛짚지 않는다', { ...opt, ...slow }, async (t) => {
  const { check } = await setup(t);
  t.test('키마다 보내는 입력 중 알림', async () => { assert.deepEqual(errors(await check('typing-ping.html')), [[]]); });
  t.test('키마다 보내는 커서 자리', async () => { assert.deepEqual(errors(await check('../unseen3/coedit-ok.html')), [[]]); });
  t.test('그래도 두 번 보내는 것은 잡는다', async () => { assert.deepEqual(errors(await check('typing-ping.html?bug')), [['ja', 'ko']]); });
  t.test('크롬이 스스로 비우는 검색 칸', async () => { assert.deepEqual(errors(await check('search-stop-ok.html')), [[]]); });
});

test('7. 임시 폴더를 남기지 않는다', slow, async (t) => {
  const mine = mkdtempSync(join(tmpdir(), 'ime-test-'));
  t.after(() => rmSync(mine, { recursive: true, force: true }));
  const env = { TEMP: mine, TMP: mine, TMPDIR: mine };
  const left = () => readdirSync(mine);
  const code = (after) => ['--input-type=module', '-e', `import { launch } from ${JSON.stringify(new URL('../src/index.js', import.meta.url).href)}; const c = await launch(); ${after}`];

  // 윈도우에서는 다른 프로세스에 SIGINT 를 보낼 수 없어서 스스로 받은 것으로 친다.
  const stopped = await node(code("process.emit('SIGINT', 'SIGINT'); setTimeout(() => console.log('still here'), 3000);"), env);
  assert.equal(stopped.code, 130, stopped.out);
  assert.deepEqual(left(), []);

  await node(code("process.kill(process.pid, 'SIGKILL'); setTimeout(() => {}, 9000);"), env);
  const [crashed] = left();
  assert.ok(crashed, '갑자기 죽으면 폴더가 남는다');
  const owner = JSON.parse(readFileSync(join(mine, crashed, 'ime-check-owner.json')));

  // 표시가 없는 폴더(옛 판, 남의 것)와 주인이 살아 있는 폴더는 건드리지 않는다.
  mkdirSync(join(mine, 'ime-check-nomark'));
  mkdirSync(join(mine, 'ime-check-alive'));
  writeFileSync(join(mine, 'ime-check-alive', 'ime-check-owner.json'), JSON.stringify({ ...owner, pid: process.pid }));
  await new Promise((r) => setTimeout(r, 2000)); // 크롬이 파이프가 끊긴 것을 알고 닫힐 때까지
  await node(code('await c.close();'), env);
  assert.deepEqual(left().sort(), ['ime-check-alive', 'ime-check-nomark']);
  assert.ok(!existsSync(join(mine, crashed)));
});

test('한 번만 나타난 차이는 조용히 넘기지 않는다', slow, async (t) => {
  const { server } = await setup(t);
  const { code, out } = await cli(server.url('review/sometimes-bug.html'));
  assert.equal(code, 0, out);
  assert.match(out, /note: .*(ja|ko).*in \d+ of \d+ tries/);
});

// 같은 날 두 번째 검토에서 나온 지적 여섯 가지.
const twice = (n) => Array.from({ length: n }, (_, i) => i + 1);

test('둘째 1. 열 때마다, 답할 때마다 다른 글을 버그라고 하지 않는다', { ...opt, ...slow }, async (t) => {
  const { check } = await setup(t);
  for (const page of ['tip-ok', 'like-ok', 'two-ok', 'ai-ok']) for (const n of twice(3)) t.test(`${page} ${n}`, async () => { assert.deepEqual(errors(await check(`${page}.html`)), [[]]); });
  t.test('그래도 두 번 가는 것은 잡는다', async () => { assert.deepEqual(errors(await check('tip-bug.html')), [['ja', 'ko']]); });
  t.test('답이 매번 달라도 두 번 가는 것은 잡는다', async () => { assert.deepEqual(errors(await check('ai-bug.html')), [['ja', 'ko']]); });
});

test('둘째 2. 커서가 간 칸과 다른 칸의 글도 견준다', { ...opt, ...slow }, async (t) => {
  const { server, check } = await setup(t);
  t.test('한 칸을 건너뛰고 글자를 흘린다', async () => {
    const r = await check('next-bug.html');
    assert.deepEqual(errors(r), [['ja', 'ko'], ['ja', 'ko'], []]);
    const { focus, others } = r.fields[0].results.find((x) => x.id === 'ko').changed;
    assert.match(focus.expected, /대표자/);
    assert.match(focus.actual, /주소/);
    assert.match(others.actual, /대표자.*요/);
  });
  t.test('멀쩡한 화면', async () => {
    const r = await check('next-ok.html');
    assert.deepEqual(errors(r), [[], [], []]);
    assert.deepEqual(r.fields.map((f) => f.enter), [true, true, false]);
  });
  t.test('본 것만 말한다', async () => {
    const { out } = await cli(server.url('review/next-ok.html'));
    assert.doesNotMatch(out, /does nothing/);
    assert.match(out, /"주소"  \(no change seen after Enter\)/);
  });
});

test('둘째 3. 단추가 켜졌는지, 체크했는지, 무엇을 골랐는지도 견준다', { ...opt, ...slow }, async (t) => {
  const { check } = await setup(t);
  t.test('꺼진 채로 남는 단추', async () => {
    const r = await check('button-bug.html');
    assert.deepEqual(errors(r), [['stale']]);
    assert.match(r.fields[0].results.find((x) => x.id === 'stale').changed.controls.actual, /등록.*disabled/);
  });
  t.test('켜지는 단추', async () => { assert.deepEqual(errors(await check('button-ok.html')), [[]]); });
  t.test('두 번 뒤집히는 체크 상자', async () => { assert.deepEqual(errors(await check('check-bug.html')), [['ja', 'ko']]); });
  t.test('두 칸 넘어가는 고르기 상자', async () => { assert.deepEqual(errors(await check('select-bug.html')), [['ja', 'ko']]); });
});

test('둘째 4. 전화번호 칸도 보고, 보지 않는 칸은 이름을 댄다', { ...opt, ...slow }, async (t) => {
  const { server, check } = await setup(t);
  t.test('전화번호 칸', async () => {
    const r = await check('type-tel.html');
    assert.deepEqual(errors(r), [[], ['filter']]);
    assert.deepEqual(r.unchecked, [{ field: '<input#m> "메일"', type: 'email' }]);
  });
  t.test('보지 않은 칸을 세고 이름을 댄다', async () => {
    const { code, out } = await cli(server.url('review/other-types.html'), '--selector', '#a, [type]');
    assert.equal(code, 0, out);
    assert.match(out, /3 fields of types this tool does not check: .*"메일" \(email\).*"누리집" \(url\).*"비밀번호" \(password\)/);
    assert.match(out, /1 field checked, 0 problems, 3 not checked/);
  });
  t.test('그런 칸뿐이면 통과가 아니다', async () => {
    const { code, out } = await cli(server.url('review/other-types.html'), '--selector', '[type]');
    assert.equal(code, 2, out);
    assert.match(out, /No text fields that can be checked/);
  });
});

test('둘째 5. 쓰던 글을 서버에 저장하는 화면을 헛짚지 않는다', { ...opt, ...slow }, async (t) => {
  const { check } = await setup(t);
  for (const n of twice(6)) t.test(`${n}`, async () => { assert.deepEqual(errors(await check('server-draft-ok.html')), [[]]); });
});

test('둘째 6. 끝나지 않는 그림이나 연결을 볼 때마다 기다리지 않는다', { ...opt, timeout: 300000 }, async (t) => {
  const { server } = await setup(t);
  t.test('그림', async () => {
    const from = Date.now();
    const { code, out } = await cli(server.url('review/hang-img.html'));
    assert.equal(code, 0, out);
    assert.equal(out.match(/note: /g).length, 1, out);
    assert.match(out, /never finished loading \(still waiting for .*\/hang\)/);
    assert.ok(Date.now() - from < 40000, `${Date.now() - from}`);
  });
  t.test('늘 열어 두는 연결', async () => {
    const from = Date.now();
    const { code, out } = await cli(server.url('review/poll-ok.html'));
    assert.equal(code, 0, out);
    assert.ok(Date.now() - from < 20000, `${Date.now() - from}`);
  });
});

test('셋째. 기준은 늘 같은데 자주 다르면 문제로 치고, 몇 번 달랐는지 말한다', { ...opt, ...slow }, async (t) => {
  const { server, check } = await setup(t);
  t.test('다섯 번에 네 번', async () => {
    const r = await check('often-bug.html');
    assert.deepEqual(errors(r), [['ja', 'ko']]);
    for (const x of r.fields[0].results.filter((y) => !y.ok && y.level === 'error')) assert.ok(x.seen.of === 10 && x.seen.tries >= 6 && x.seen.tries < 10, JSON.stringify(x.seen));
  });
  t.test('명령줄', async () => {
    const { code, out } = await cli(server.url('bench/chat-textarea-bug.html'));
    assert.equal(code, 1, out);
    assert.match(out, /seen in 6 of 6 tries/);
  });
  for (const n of twice(3)) t.test(`맞을 때도 있는 버그 ${n}`, async () => { assert.deepEqual(errors(await check('../bench/chat-flag-late-bug.html')), [['ko']]); });
  for (const n of twice(2)) t.test(`줄마다 새로 지은 id 를 버그라고 하지 않는다 ${n}`, async () => { assert.deepEqual(errors(await check('../unseen4/todo-ok.html')), [[]]); });
});
