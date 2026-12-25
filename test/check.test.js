import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { check as run, launch } from '../src/index.js';
import { KEYS, composeAll, endings, steps } from '../src/type.js';
import { serve } from './serve.js';

const page = (name) => new URL(`./pages/${name}`, import.meta.url).href;
const bad = (r) => r.fields.map((f) => f.results.filter((x) => !x.ok).map((x) => x.id));
const opt = { concurrency: true };

test('한 글자를 치는 순서', () => {
  assert.deepEqual(steps('한'), ['ㅎ', '하', '한']);
  assert.deepEqual(steps('요'), ['ㅇ', '요']);
  assert.deepEqual(steps('a'), ['a']);
});

const cli = (...args) => new Promise((done) => {
  const p = spawn(process.execPath, [fileURLToPath(new URL('../bin/ime-check.js', import.meta.url)), ...args]);
  let out = '';
  let stdout = '';
  p.stdout.on('data', (d) => { out += d; stdout += d; });
  p.stderr.on('data', (d) => { out += d; });
  p.on('close', (code) => done({ code, out, stdout }));
});

test('브라우저로 확인', opt, async (t) => {
  const chrome = await launch();
  t.after(() => chrome.close());
  const check = (url) => run(url, { chrome });
  await Promise.all([
    t.test('막지 않은 채팅창은 셋 다 걸린다', async () => {
      const r = await check(page('chat.html'));
      assert.deepEqual(bad(r), [['ja', 'safari', 'ko']]);
      assert.equal(r.ok, false);
      assert.match(r.fields[0].results.find((x) => x.id === 'ko').changed.page.actual, /안녕하세요 요/);
    }),
    t.test('isComposing 만 보면 사파리에서만 걸린다', async () => {
      const r = await check(page('chat.html?guard=composing'));
      assert.deepEqual(bad(r), [['safari']]);
      assert.equal(r.ok, true, '옛 사파리는 주의라서 실패로 치지 않는다');
    }),
    t.test('229 까지 보면 통과한다', async () => {
      const r = await check(page('chat.html?guard=full'));
      assert.deepEqual(bad(r), [[]]);
      assert.equal(r.fields[0].enter, true);
    }),
    t.test('브라우저 기본 폼은 통과한다', async () => {
      const r = await check(page('form.html'));
      assert.deepEqual(bad(r), [[]]);
      assert.equal(r.fields[0].enter, true);
    }),
    t.test('조합 도중에 값을 고쳐 쓰면 걸리고, 끝난 뒤에 고치면 통과한다', async () => {
      assert.deepEqual(bad(await check(page('rewrite.html'))), [['typing'], []]);
    }),
    t.test('섀도 돔 안의 편집 칸도 찾고, 시계처럼 저절로 바뀌는 글은 빼고 본다', async () => {
      const r = await check(page('editable.html'));
      assert.deepEqual(bad(r), [['ja', 'safari']]);
      assert.deepEqual(r.fields[0].unstable, ['page']);
    }),
    t.test('못 여는 주소는 오류로 알린다', async () => {
      await assert.rejects(check('http://127.0.0.1:9/'), /Could not open/);
    }),
  ]);
});

// 문제집 전체는 npm run bench 로 푼다. 여기서는 검사 종류마다 하나씩만 본다.
test('종류마다 하나씩', opt, async (t) => {
  const chrome = await launch();
  const server = await serve();
  t.after(async () => { await chrome.close(); await server.close(); });
  const errors = async (name, options) => {
    const r = await run(server.url(`bench/${name}.html`), { chrome, ...options });
    return r.fields.map((f) => f.results.filter((x) => !x.ok && x.level === 'error').map((x) => x.id));
  };
  for (const [what, name, expected, options] of [
    ['keydown 으로 막는 숫자 칸에 한글이 들어가면', 'digits-keydown-bug', [['filter']]],
    ['화면이 마지막 글자를 못 따라오면', 'search-live-bug', [['stale']]],
    ['쉼표에서 마지막 글자가 갈라지면', 'tag-comma-bug', [['split']]],
    ['칸을 떠날 때 마지막 글자가 빠지면', 'tag-blur-bug', [['leave']]],
    ['조합 중인 Escape 에 창이 닫히면', 'dialog-escape-bug', [['escape']]],
    ['조합 중인 화살표에 목록이 움직이면', 'complete-arrow-bug', [['arrow']]],
    ['iframe 안의 채팅창도', 'chat-iframe-bug', [['ja', 'ko']]],
    ['먼저 나온 칸 말고 늦게 나온 칸에서', 'chat-late-bug', [[], ['ja', 'ko']]],
    ['시각이 찍혀 화면 글이 늘 달라도', 'chat-timestamp-bug', [['ja', 'ko']]],
  ]) t.test(`${what} 걸린다`, async () => { assert.deepEqual(await errors(name, options), expected); });
  for (const [what, name] of [
    ['글자마다 저장해서 요청 수가 달라도', 'chat-autosave-ok'],
    ['숫자가 아닌 글자를 바로 지우는 칸은', 'digits-input-ok'],
    ['type=search 칸을 크롬이 스스로 비우는 것은', 'search-live-ok'],
    ['세 글자 제한이 있는 칸은', 'max-native-ok'],
  ]) t.test(`${what} 통과한다`, async () => { assert.deepEqual(await errors(name), [[]]); });
  t.test('입력 횟수를 세어 보여 주는 화면은 통과한다', async () => {
    const r = await run(server.url('unseen/save-count-ok.html'), { chrome });
    assert.equal(r.ok, true);
    assert.deepEqual(r.fields[0].unstable, ['page']);
  });
  t.test('자음 하나를 지우다 옆 태그까지 지우면 걸린다', async () => {
    const r = await run(server.url('unseen/tag-backspace-bug.html'), { chrome });
    assert.deepEqual(bad(r), [['erase']]);
  });
});

// 조합 중 keydown 의 key 는 맥 크롬이 진짜 키 이름, 윈도우 크롬이 'Process' 다. 두 모양으로 보내고 어느 쪽에서 달랐는지 적는다.
test('키 모양: 어느 모양에서 달랐는지 적는다', opt, async (t) => {
  const chrome = await launch();
  const server = await serve();
  t.after(async () => { await chrome.close(); await server.close(); });
  const failed = async (path, id) => (await run(server.url(path), { chrome })).fields[0].results.find((x) => x.id === id);
  await Promise.all([
    t.test('key 가 Escape 인지만 보는 화면은 맥 모양에서만 걸린다', async () => {
      const r = await failed('bench/dialog-escape-bug.html', 'escape');
      assert.equal(r.ok, false);
      assert.deepEqual([r.platforms, r.notSeenOn], [['mac-chrome'], ['windows-chrome']]);
    }),
    t.test('keyup 으로 Enter 를 받는 화면은 두 모양 모두에서 걸린다', async () => {
      const r = await failed('bench/chat-keyup-bug.html', 'ja');
      assert.equal(r.ok, false);
      assert.deepEqual(r.platforms, ['mac-chrome', 'windows-chrome']);
      assert.equal(r.notSeenOn, undefined);
    }),
    t.test('키와 상관없는 것과 옛 사파리 순서도 무엇인지 적는다', async () => {
      assert.deepEqual((await failed('rewrite.html', 'typing')).platforms, ['any']);
      assert.deepEqual((await failed('chat.html?guard=composing', 'safari')).platforms, ['old-safari']);
    }),
    t.test('쉼표에서 갈라지는 태그 칸은 맥 모양(마지막 글자와 한 덩어리)에서만 걸린다', async () => {
      const r = await failed('bench/tag-comma-bug.html', 'split');
      assert.equal(r.level, 'error');
      assert.deepEqual([r.platforms, r.notSeenOn], [['mac-chrome'], ['windows-chrome']]);
      assert.deepEqual(r.changed.value, { expected: '', actual: '요,' });
    }),
    t.test('입력기만 쓰는 Tab 에 움직이는 화면은 한국어 Tab 문구로 말하지 않는다', async () => {
      const r = await run(server.url('tab-reset.html'), { chrome });
      assert.deepEqual(bad(r), [['jaTab']]);
      const [tab] = r.fields[0].results.filter((x) => x.id === 'jaTab');
      assert.equal(tab.level, 'warning', '맥 모양에서만 다르면 주의다');
      assert.deepEqual([tab.platforms, tab.notSeenOn], [['mac-chrome'], ['windows-chrome']]);
      assert.doesNotMatch(tab.message, /Korean/);
      assert.equal(r.fields[0].results.find((x) => x.id === 'leave').ok, true, '한국어 Tab 은 조합 없이 친 것과 끝이 같다');
    }),
  ]);
});

// 맥은 229 keydown 하나에 '요,' 가 한 덩어리로, 윈도우는 'Process' 뒤에 진짜 쉼표가 온다.
// 진짜 키 이름을 실은 229 keydown 뒤에 진짜 쉼표를 또 보내는 순서는 어느 쪽에도 없다.
test('쉼표를 보내는 순서', async (t) => {
  // 검사와 창을 섞어 쓰지 않게 크롬을 따로 켠다.
  const chrome = await launch();
  const server = await serve();
  t.after(async () => { await chrome.close(); await server.close(); });
  const sent = async (end, win) => {
    const tab = await chrome.page((send) => Promise.all([send('Runtime.enable'), send('Emulation.setFocusEmulationEnabled', { enabled: true })]));
    try {
      let loaded;
      const load = new Promise((r) => { loaded = r; });
      tab.on(({ method, params }, from) => {
        if (method === 'Fetch.requestPaused') from.send('Fetch.continueRequest', { requestId: params.requestId }).catch(() => {});
        else if (method === 'Page.loadEventFired' && from.own) loaded();
      });
      await tab.send('Page.navigate', { url: server.url('form.html') });
      await load;
      const ask = async (expression) => (await tab.send('Runtime.evaluate', { expression, returnByValue: true })).result.value;
      await ask(`(() => {
        const t = document.querySelector('input');
        t.focus();
        window.log = [];
        t.addEventListener('keydown', (e) => window.log.push(\`keydown \${e.key} \${e.keyCode}\`));
        t.addEventListener('input', (e) => { if (e.data) window.log.push(\`input \${e.data}\`); });
      })()`);
      const last = await composeAll(tab, '하요');
      await ask('window.log.length = 0');
      await end(tab, last, KEYS.comma, win);
      return await ask('[...window.log, document.querySelector("input").value]');
    } finally { await tab.close(); }
  };
  assert.deepEqual(await sent(endings.joined), ['keydown , 229', 'input 요,', '하요,']);
  assert.deepEqual(await sent(endings.ko, true), ['keydown Process 229', 'input 요', 'keydown , 188', 'input ,', '하요,']);
});

test('명령줄: 문제가 있으면 1, 없으면 0, 못 보면 2', opt, async (t) => {
  const server = await serve();
  t.after(() => server.close());
  const broken = await cli(server.url('bench/tag-enter-bug.html'));
  assert.equal(broken.code, 1);
  for (const part of [/<input#t> "태그"/, /typed: 안녕하세요, then pressed Enter/, /expected "#안녕하세요", got "#안녕하세요 #요"/, /fix: /]) assert.match(broken.out, part);
  assert.match(broken.out, /Seen with the macOS Chrome key order; not with the Windows Chrome one\./);
  const tab = await cli(server.url('tab-reset.html'));
  assert.equal(tab.code, 0, '맥 모양에서만 다른 입력기 Tab 은 주의다');
  assert.match(tab.out, /warning jaTab: Tab that only picks a suggestion of the IME/);
  assert.doesNotMatch(tab.out, /Korean syllable/);
  assert.equal((await cli(server.url('chat.html?guard=full'))).code, 0);
  assert.equal((await cli(server.url('nothing-here.html'))).code, 2);
  assert.equal((await cli(server.url('chat.html'), '--max', 'abc')).code, 2);
});

test('명령줄: --json 이면 못 봤을 때도 까닭을 JSON 으로 알린다', async () => {
  const r = await cli('http://127.0.0.1:9/', '--json');
  assert.equal(r.code, 2);
  const o = JSON.parse(r.stdout);
  assert.equal(o.ok, false);
  assert.match(o.error, /Could not open/);
  assert.match(r.out, /ime-check: Could not open/, '사람이 읽을 한 줄은 그대로 stderr 에 남는다');
});

// 쓰던 창을 비우려고 about:blank 로 옮기는데, 그것이 자리 잡기 전에 창을 다시 내주면
// 실제 사이트에서 다음 이동에 크롬이 30초 동안 답하지 않는 때가 있었다.
test('다 쓴 창은 빈 화면이 자리 잡은 뒤에 돌려 쓴다', async (t) => {
  const chrome = await launch();
  const server = await serve();
  t.after(async () => { await chrome.close(); await server.close(); });
  let early = 0;
  for (let i = 0; i < 40; i++) {
    const tab = await chrome.page((send) => send('Runtime.enable'));
    let landed = false;
    let there;
    const arrived = new Promise((r) => { there = r; });
    tab.on(({ method, params }, from) => {
      if (method === 'Fetch.requestPaused') from.send('Fetch.continueRequest', { requestId: params.requestId }).catch(() => {});
      else if (method === 'Page.frameNavigated' && from.own) { if (params.frame.url === 'about:blank') landed = true; else there(); }
    });
    await tab.send('Page.navigate', { url: server.url('chat.html') });
    await arrived;
    // 화면이 움직이기 시작한 뒤에 닫아야 실제와 비슷하다. 옮겨 가자마자 닫으면 고치기 전에도 늘 통과한다(확인함).
    await tab.send('Runtime.evaluate', { expression: 'document.title' });
    await tab.close();
    if (!landed) early++;
  }
  assert.equal(early, 0, '빈 화면이 자리 잡기 전에 닫기가 끝난 횟수');
});
