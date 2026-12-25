// 자판 기록 도구(tools/). 여기서 만드는 기록은 모두 흉내이고, 임시 폴더에만 쓴다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { request } from 'node:http';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from '../src/index.js';
import { KEYS, composeAll, endings, plain, press } from '../src/type.js';
import { STEPS, start } from '../tools/record.mjs';
import { align, compare, sentOrders } from '../tools/compare.mjs';

const slow = { timeout: 120000 };
const WIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';
const CODES = ['Enter', 'Tab', 'Escape', 'Comma', 'Space', 'Backspace', 'ArrowDown', 'ArrowLeft'];
const recording = () => ({
  userAgent: WIN, platform: 'Windows',
  steps: STEPS.map((id) => ({ id, events: [{ t: 1, type: 'keydown', key: 'Process', code: 'Enter', keyCode: 229, isComposing: true, value: '안녕' }] })),
});
const open = async (t, options) => {
  const dir = mkdtempSync(join(tmpdir(), 'ime-record-test-'));
  const server = await start({ dir, ...options });
  t.after(async () => { await server.close(); rmSync(dir, { recursive: true, force: true }); });
  // fetch 는 Host 와 Origin 을 마음대로 못 바꾸므로 직접 보낸다.
  const post = (body, headers = {}, path = '/save', method = 'POST') => new Promise((ok, no) => {
    const u = new URL(server.url);
    const r = request({ host: u.hostname, port: u.port, path, method, headers: { origin: u.origin, 'content-type': 'application/json', ...headers } }, async (res) => {
      let s = ''; for await (const d of res) s += d;
      ok({ status: res.statusCode, body: s });
    });
    r.on('error', no);
    r.end(typeof body === 'string' ? body : JSON.stringify(body));
  });
  return { dir, server, post };
};

test('기록 서버: 남이 보낸 것, 큰 것, 기록이 아닌 것은 받지 않는다', async (t) => {
  const { dir, server, post } = await open(t);
  assert.match(server.url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
  const status = async (...a) => (await post(...a)).status;
  assert.equal(await status(recording(), { origin: 'https://example.com' }), 403);
  assert.equal(await status(recording(), { origin: 'null' }), 403);
  assert.equal(await status(recording(), { host: 'example.com' }), 403);
  assert.equal(await status(recording(), { 'content-type': 'text/plain' }), 415);
  assert.equal(await status(recording(), {}, '/other'), 404);
  assert.equal(await status(recording(), {}, '/save', 'PUT'), 404);
  assert.equal(await status('{'), 400);
  assert.equal(await status({ hello: 1 }), 400);
  assert.equal(await status({ ...recording(), steps: recording().steps.slice(1) }), 400);
  const big = JSON.stringify({ ...recording(), pad: 'x'.repeat(1024 * 1024) });
  assert.equal(await status(big, { 'content-length': Buffer.byteLength(big) }), 413);
  assert.equal(await status(big, { 'transfer-encoding': 'chunked' }), 413, '길이를 말하지 않아도 받으면서 센다');
  const empty = (more) => ({ ...recording(), steps: recording().steps.map((s, i) => (i ? s : { id: s.id, events: [], ...more })) });
  assert.equal(await status(empty()), 400, '넘겼다는 말 없이 빈 단계는 받지 않는다');
  assert.equal(await status(empty({ skipped: 'yes' })), 400);
  assert.deepEqual(readdirSync(dir), []);
});

test('기록 서버: 있는 파일을 덮어쓰지 않고, 정해 둔 것만 저장한다', async (t) => {
  const { dir, post } = await open(t, { now: () => new Date(2026, 11, 25, 9, 5) });
  const name = 'windows-chrome-20261225-0905';
  writeFileSync(join(dir, `${name}.json`), '먼저 있던 것');
  assert.deepEqual(await post({ ...recording(), secret: 'x' }), { status: 200, body: `{"file":"${name}-2.json"}` });
  assert.equal((await post(recording())).status, 200);
  assert.deepEqual(readdirSync(dir).sort(), [`${name}-2.json`, `${name}-3.json`, `${name}.json`]);
  assert.equal(readFileSync(join(dir, `${name}.json`), 'utf8'), '먼저 있던 것');
  assert.deepEqual(JSON.parse(readFileSync(join(dir, `${name}-2.json`), 'utf8')), recording());
});

/** 기록 화면을 도구의 크롬으로 연다. */
const visit = async (t, url) => {
  const chrome = await launch();
  t.after(() => chrome.close());
  const tab = await chrome.page((send) => Promise.all([send('Runtime.enable'), send('Emulation.setFocusEmulationEnabled', { enabled: true })]));
  const load = new Promise((ok) => tab.on(({ method, params }, from) => {
    if (method === 'Fetch.requestPaused') from.send('Fetch.continueRequest', { requestId: params.requestId }).catch(() => {});
    else if (method === 'Page.loadEventFired' && from.own) ok();
  }));
  await tab.send('Page.navigate', { url });
  await load;
  const ask = async (expression) => (await tab.send('Runtime.evaluate', { expression, returnByValue: true })).result.value;
  /** 화면이 그렇게 될 때까지 기다린다. */
  const until = async (expression) => {
    for (const end = Date.now() + 8000; Date.now() < end;) { if (await ask(expression)) return; await new Promise((r) => { setTimeout(r, 50); }); }
    assert.fail(`기다려도 안 됨: ${expression} / ${await ask('document.body.innerText')}`);
  };
  /** n 번째 단계의 새 칸이 준비될 때까지. */
  const ready = (n) => until(`document.getElementById('count').textContent === '${n} / 8' && !now.closed && !now.input.value && document.activeElement === now.input`);
  const said = (text) => until(`document.getElementById('say').textContent.includes(${JSON.stringify(text)})`);
  return { tab, ask, ready, said, until };
};
const ko = async (tab, k, text = '안녕') => endings.ko(tab, await composeAll(tab, text), k, true);

test('기록 화면: 잘못 치면 까닭을 말하고 같은 단계를 다시 한다', slow, async (t) => {
  const { server } = await open(t);
  const { tab, ask, ready, said } = await visit(t, server.url);
  await ready(1);
  await plain(tab, 'dkssud');
  await press(tab, KEYS.enter);
  await said('한글 입력이 꺼져 있었어요');
  await ready(1);
  await plain(tab, '안녕'); // 글자는 맞아도 조합 신호가 없으면 받지 않는다
  await press(tab, KEYS.enter);
  await said('한글 입력이 꺼져 있었어요');
  await ready(1);
  await ko(tab, KEYS.enter, '안너');
  await said('안너');
  await ready(1);
  await ko(tab, KEYS.space);
  await said('다른 키가 눌렸어요');
  await ready(1);
  await ko(tab, KEYS.enter);
  await said('됐어요');
  await ask('document.getElementById("again").click()');
  await ready(1);
  await ko(tab, KEYS.enter);
  await said('됐어요');
  await ready(2);
  await ko(tab, KEYS.tab);
  await said('됐어요');
  await ready(3);
});

test('기록 화면: 두 번 안 되면 넘길 수 있고, 넘긴 단계도 저장하고 견준다', slow, async (t) => {
  const { dir, server } = await open(t);
  const { tab, ask, ready, said, until } = await visit(t, server.url);
  const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
  const offered = () => ask('!document.getElementById("skip").hidden');
  const click = (id) => ask(`document.getElementById("${id}").click()`);
  await ready(1);
  await ko(tab, KEYS.enter);
  await wait(100);
  await press(tab, KEYS.enter);
  await said('키가 두 번 눌렸어요');
  await ready(1);
  assert.equal(await offered(), false);
  await ko(tab, KEYS.enter);
  await said('됐어요');
  await ready(2);
  // Tab 을 여러 번 눌러도 화면 밖으로 나가지 않는다. 뒤의 Tab 은 기록에 섞이지 않는다.
  await ko(tab, KEYS.tab);
  for (let i = 0; i < 5; i++) await press(tab, KEYS.tab);
  assert.equal(await ask('document.activeElement.id'), 'catch');
  await said('됐어요');
  await ready(3);
  // 조합이 먼저 끝나 버려 늘 늦었다고 하는 입력기
  for (let i = 0; i < 2; i++) {
    assert.equal(await offered(), false);
    await endings.none(tab, await composeAll(tab, '안녕'));
    await wait(250);
    await press(tab, KEYS.escape);
    await said('밑줄이 사라진 뒤에 눌렀어요');
    await ready(3);
    await ask('document.getElementById("say").textContent = ""');
  }
  assert.equal(await offered(), true);
  await click('skip');
  // 아무 말 없이 멈춘 화면: 다시 를 두 번 누르면 나온다.
  for (let n = 4; n <= 8; n++) {
    await ready(n);
    assert.equal(await offered(), false, '다음 단계에서는 다시 숨는다');
    await click('again');
    assert.equal(await offered(), false);
    await click('again');
    assert.equal(await offered(), true);
    await click('skip');
  }
  await said('저장한 파일: ');
  await until('document.getElementById("skip").hidden');
  const rec = JSON.parse(readFileSync(join(dir, readdirSync(dir)[0]), 'utf8'));
  assert.deepEqual(rec.steps.map((s) => s.skipped), [undefined, undefined, true, true, true, true, true, true]);
  assert.equal(rec.steps[1].events.filter((e) => e.type === 'keydown' && e.code === 'Tab').length, 2, '한 번 누른 Tab: 229 와 진짜');
  assert.ok(rec.steps[2].events.some((e) => e.code === 'Escape'), '안 된 시도의 신호는 남는다');
  assert.deepEqual(rec.steps[3].events, []);
  const { text, differences } = await compare({ ...rec, userAgent: WIN });
  assert.deepEqual(differences.tab, []);
  assert.equal(differences.escape, null);
  assert.match(text, /\[escape\] 넘긴 단계라 견주지 않는다/);
  assert.match(text, /견주지 못한 키: escape, comma, space, backspace, down, left/);
  assert.doesNotMatch(text, /모두 같다/);
});

test('기록 화면: 여덟 번을 마치면 파일이 생긴다', slow, async (t) => {
  const { dir, server } = await open(t);
  const { tab, ask, ready, said } = await visit(t, server.url);
  const keys = [KEYS.enter, KEYS.tab, KEYS.escape, KEYS.comma, KEYS.space, KEYS.backspace, KEYS.down, { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37 }];
  for (const [i, k] of keys.entries()) { await ready(i + 1); await ko(tab, k); }
  await said('저장한 파일: ');
  const files = readdirSync(dir);
  assert.equal(files.length, 1);
  assert.match(files[0], /^\w+-(chrome|edge)-\d{8}-\d{4}\.json$/);
  assert.ok((await ask('document.body.innerText')).includes(files[0]));
  const rec = JSON.parse(readFileSync(join(dir, files[0]), 'utf8'));
  assert.deepEqual(Object.keys(rec), ['userAgent', 'platform', 'steps']);
  const got = rec.steps.map((s) => new Set(s.events.map((e) => e.type)));
  for (const type of ['keydown', 'keyup', 'beforeinput', 'input', 'compositionstart', 'compositionupdate', 'compositionend']) assert.ok(got.every((s) => s.has(type)), type);
  assert.ok(got[1].has('blur'), 'Tab 은 칸을 떠난다');
  assert.ok(rec.steps.every((s, i) => s.events.some((e) => e.type === 'keydown' && e.code === CODES[i] && e.keyCode === 229 && e.key === 'Process' && e.value === '안녕')));
});

test('견주기: 순서 맞추기', () => {
  const a = { type: 'keydown', key: 'Process', keyCode: 229, isComposing: true };
  const b = { type: 'compositionend', data: '녕' };
  const c = { type: 'keyup', key: 'Enter', keyCode: 13, isComposing: false };
  assert.deepEqual(align([a, b, c], [a, b, c]).map((r) => r.differs), [[], [], []]);
  assert.deepEqual(align([a, c], [a, b, c]).map((r) => r.differs), [[], ['missing'], []]);
  assert.deepEqual(align([a, b, c], [a, c]).map((r) => r.differs), [[], ['extra'], []]);
  assert.deepEqual(align([{ ...a, key: 'Enter', keyCode: 13, isComposing: false }, b, c], [a, b, c]).map((r) => r.differs), [['key', 'keyCode', 'isComposing'], [], []]);
});

test('견주기: 도구가 보낸 그대로면 같고, 일부러 바꾼 곳만 표시한다', slow, async (t) => {
  for (const [ua, win] of [[WIN, true], ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/143.0.0.0 Safari/537.36', false]]) {
    const sent = await sentOrders(win);
    const rec = { userAgent: ua, platform: '', steps: STEPS.map((id) => ({ id, events: sent[id] })) };
    if (win) {
      const enter = (await compare(rec)).differences;
      assert.ok(Object.values(enter).every((d) => d.length === 0), '같은 것에 다름을 찍지 않는다');
    }
    const planted = structuredClone(rec);
    const [enter, tab] = planted.steps.map((s) => s.events);
    enter.find((e) => e.type === 'keydown' && e.code === 'Enter').isComposing = false;
    tab.splice(tab.findLastIndex((e) => e.type === 'compositionend'), 1);
    const { text, differences } = await compare(planted);
    assert.deepEqual(Object.entries(differences).filter(([, d]) => d.length).map(([id, d]) => [id, d.map((r) => r.differs)]), [['enter', [['isComposing']]], ['tab', [['missing']]]]);
    assert.match(text, /≠ .*← 다름: isComposing/);
    assert.match(text, /≠ \(없음\).*compositionend.*← 기록에는 없음/);
    assert.match(text, /다른 키: enter, tab/);
    if (win) {
      const { dir } = await open(t);
      const file = join(dir, 'planted.json');
      writeFileSync(file, JSON.stringify(planted));
      const run = (...a) => spawnSync(process.execPath, [fileURLToPath(new URL('../tools/compare.mjs', import.meta.url)), ...a], { encoding: 'utf8' });
      const r = run(file);
      assert.equal(r.status, 1);
      assert.equal(r.stdout.trimEnd(), text);
      assert.equal(run().status, 2);
    }
  }
});
