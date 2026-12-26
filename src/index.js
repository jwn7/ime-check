export { launch } from './chrome.js';
import { launch } from './chrome.js';
import { inPage } from './inject.js';
import { KEYS, composeAll, endings, eraseComposed, erasePlain, plain, plainWithTypo, press } from './type.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\]|.*\.localhost|.*\.test)$/;
const DEFAULT_TEXT = '안녕하세요';

const COMPOSING = 'while the last syllable was still being composed';
// 조합 중 keydown 의 모양. 어느 모양으로 보냈을 때 달랐는지를 결과의 platforms 에 적는다.
// any 는 키와 상관없이 조합만으로 난 것, old-safari 는 옛 사파리 순서다.
const MAC = 'mac-chrome';
const WIN = 'windows-chrome';
const CHECKS = {
  typing: {
    platforms: ['any'],
    message: 'Typing Korean breaks: the page changes the field while a syllable is still being composed.',
    fix: 'Do not rewrite the value (format, trim, redraw the field, set state from a stale copy) between compositionstart and compositionend. Do it on compositionend.',
  },
  filter: {
    platforms: ['any'],
    message: 'Korean gets past the limit or filter of this field. One key per letter is stopped, composed text is not.',
    fix: 'preventDefault on keydown cannot stop an IME. Clean the value in the input event when event.isComposing is false, and again on compositionend.',
  },
  stale: {
    platforms: ['any'],
    message: 'The page does not catch up with the last syllable: after typing, it shows something else than it does without composition.',
    fix: 'If the input handler skips while event.isComposing is true, run the same code on compositionend.',
  },
  ja: {
    did: `pressed Enter ${COMPOSING}, only to confirm the word`,
    message: 'Enter that only confirms a word (Japanese, Chinese) also triggers the action.',
    fix: 'Return early from the keydown handler when event.isComposing is true. Do not use keyup for Enter: isComposing is already false there.',
  },
  safari: {
    platforms: ['old-safari'],
    did: 'pressed Enter to confirm the word, in the event order of older Safari',
    message: 'In older Safari (WebKit before April 2026), the Enter that confirms a word also triggers the action.',
    fix: 'Also return early when event.keyCode === 229. Older Safari reports isComposing as false on this keydown.',
  },
  ko: {
    did: `pressed Enter ${COMPOSING}`,
    message: 'In Korean, Enter while the last syllable is still being composed does not act exactly once with the full text.',
    fix: 'Return early while event.isComposing is true and act on the real Enter that arrives right after it. If you keep your own flag, clear it on compositionend without a timer.',
  },
  split: {
    did: `pressed comma or space ${COMPOSING}`,
    message: 'Comma or space right after a Korean syllable does not split the text the way it does without composition.',
    fix: 'Do not split on keydown. Split the value at the comma or space in the input event when event.isComposing is false, and on compositionend.',
  },
  leave: {
    did: `pressed Tab ${COMPOSING}`,
    message: 'Tab right after a Korean syllable does not end the same as without composition.',
    fix: 'Return early from the keydown handler when event.isComposing is true, and read the field itself on blur instead of a copy.',
  },
  jaTab: {
    did: `pressed Tab ${COMPOSING}, only to pick a suggestion of the IME`,
    message: 'Tab that only picks a suggestion of the IME (Japanese) also triggers the action.',
    fix: 'Return early from the Tab handler when event.isComposing is true or event.keyCode === 229.',
  },
  escape: {
    did: `pressed Escape ${COMPOSING}, only to cancel the conversion`,
    message: 'Escape that only cancels a conversion (Japanese, Chinese) also triggers the action.',
    fix: 'Return early from the Escape handler when event.isComposing is true or event.keyCode === 229.',
  },
  erase: {
    platforms: [MAC],
    did: 'typed one letter and erased it with Backspace while it was still being composed',
    message: 'Erasing a half-typed syllable also deletes something else on the page.',
    fix: 'Return early from the Backspace handler when event.isComposing is true, and look at the field itself, not at a copy, to see if it is empty.',
  },
  arrow: {
    platforms: [MAC],
    did: `pressed an arrow key ${COMPOSING}`,
    message: 'An arrow key that belongs to the IME also moves something on the page. In Korean on macOS it then moves twice.',
    fix: 'Return early from the arrow key handler when event.isComposing is true.',
  },
};

// 무엇을 견줄지. 한글은 글자마다 입력 신호가 더 많이 온다. 그래서 치는 방법이 다른 두 모습에서는
// 요청 횟수(requests)를 견주지 않고, 보낸 내용(sent)만 본다.
const ACROSS = ['value', 'shown', 'focus', 'page', 'others', 'controls', 'submits', 'url', 'opened', 'sent'];
const SAME = [...ACROSS, 'marks', 'requests'];
// 다음 칸이 없는데 Tab 을 누르면 크롬이 바쁠 때 커서가 그대로 있기도 하고 없어지기도 한다(확인함). 그래서 Tab 뒤에는 다른 칸으로 갔는지만 본다.
const leaving = (keys) => keys.map((k) => (k === 'focus' ? 'went' : k));
// 자리마다 따로 견주는 것. 나머지는 값이 하나다.
const PLACED = ['page', 'others', 'controls', 'marks'];
// 치던 칸이 화면에서 없어졌을 때 inject.js 가 value 로 주는 말.
const GONE = '(field is gone)';
// 다르다고 말하기 전에 두 방법을 몇 번씩 해 보는지. TRIES 번 모두 다르거나, 기준은 MORE 번 모두 같은데
// 견줄 방법은 ENOUGH 번 넘게 다르면 문제로 친다. 어느 쪽이든 기준은 한 번도 흔들리지 않아야 한다.
// 무작위로 n 가지 가운데 하나를 보여 주는 화면이 한 번 견줄 때 우연히 걸릴 확률:
//   n=2  0.049% + 0.074%    n=3  0.036% + 0.004%    n=4  0.017% + 0.0004%
const TRIES = 6;
const MORE = 10;
const ENOUGH = 6;

// 마지막 입력 뒤에 얼마나 더 지켜볼지(밀리초). 화면이 걸어 둔 타이머와 요청이 남아 있으면 PATIENCE 까지 기다린다.
// 언제 움직일지 알 수 없는 것(워커, 웹소켓, 되풀이되는 타이머)이 있는 화면은 적어도 FLOOR 만큼 본다.
const PATIENCE = 3500;
const FLOOR = 800;
// 숫자만 다를 때, 그 숫자가 저절로 바뀌는 것인지 손을 떼고 지켜보는 시간. 1초마다 바뀌는 것까지 잡는다.
const WATCH = 1500;
// 글과 틀은 다 왔는데 그림 같은 것이 끝나지 않을 때 처음에 기다리는 시간. 한 번 겪으면 그다음부터는 BRIEF 만 기다린다.
const UNFINISHED = 10000;
const BRIEF = 300;
// 화면을 여는 동안 이만큼 끝나지 않은 요청은 늘 열어 두는 연결로 보고 기다리지 않는다.
const ENDLESS = 3000;

const prepare = (send) => Promise.all([
  send('Runtime.enable'),
  send('Emulation.setFocusEmulationEnabled', { enabled: true }),
  send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }),
  send('Page.addScriptToEvaluateOnNewDocument', { source: `(${inPage})()` }),
]);

const path = (url) => { const u = new URL(url); return u.pathname + u.search; };
// 쓰기 요청의 종류. 친 글자와 숫자만 다르면 같은 종류로 본다.
const kind = (write) => write.replace(/[ㄱ-ㅎㅏ-ㅣ가-힣]|%[0-9A-F]{2}/gi, '').replace(/\d+/g, '0');

async function open(chrome, url, o, need) {
  const page = await chrome.page(prepare, o.timeout);
  try { return await visit(page, url, o, need); } catch (e) {
    await page.close();
    throw e.code ? Object.assign(new Error(`${url} stopped answering for ${o.timeout / 1000} s.`), { code: e.code }) : e;
  }
}

async function visit(page, url, o, need) {
  const writes = [];
  const opened = new Map(); // 화면이 연 새 창과 그 주소
  const inflight = new Map(); // 창이 부른 워커 파일은 워커 쪽에서 끝났다고 알려 온다. 그래서 번호로만 짝짓는다.
  const giveUp = (older) => { for (const [id, r] of inflight) if (Date.now() - r.at >= older) { o.endless.add(r.what); inflight.delete(id); } };
  let loose = false;
  let loaded;
  const load = new Promise((r) => { loaded = r; });
  // 따로 허락하지 않으면 이 컴퓨터로 가는 쓰기만 보낸다. 이 컴퓨터의 화면이라도 바깥 서버에 쓰는 것은 막는다.
  const mayWrite = (to) => o.allowWrites ?? (o.local && LOCAL.test(new URL(to).hostname));
  // 끝없이 받는 화면이면 기다리다 그대로 본다.
  const enough = () => { o.unfinished ??= [...inflight.values()].map((r) => r.what.split(' ')[1]); giveUp(0); loaded(); };
  let slow = setTimeout(enough, o.timeout);
  page.on(({ method, params }, from) => {
    if (method === 'Page.loadEventFired') { if (from.own) loaded(); }
    else if (method === 'Page.domContentEventFired') { if (from.own && slow) { clearTimeout(slow); slow = setTimeout(enough, o.unfinished ? BRIEF : Math.min(UNFINISHED, o.timeout)); } }
    else if (method === 'Target.attachedToTarget') { if (from.type === 'page') opened.set(from.targetId, ''); else loose = true; }
    else if (method === 'Target.detachedFromTarget') { for (const [id, r] of inflight) if (r.by === from.targetId && !from.own) inflight.delete(id); }
    else if (method === 'Network.webSocketCreated') loose = true;
    else if (method === 'Network.requestWillBeSent') {
      const what = `${params.request.method} ${params.request.url.split(/[?#]/)[0]}`;
      // 끝나지 않는 연결은 기다릴 수 없다. 그것으로 언제 새 글이 올지는 모른다.
      if (params.type === 'EventSource') loose = true;
      else if (o.endless.has(what)) loose ||= params.type === 'Fetch' || params.type === 'XHR';
      else inflight.set(params.requestId, { by: from.targetId, what, at: Date.now() });
    }
    else if (method === 'Network.loadingFinished' || method === 'Network.loadingFailed') inflight.delete(params.requestId);
    else if (method === 'Page.javascriptDialogOpening') from.send('Page.handleJavaScriptDialog', { accept: params.type === 'beforeunload' }).catch(() => {});
    else if (method === 'Fetch.requestPaused') {
      const { method: verb, url: to, postData } = params.request;
      const write = !['GET', 'HEAD', 'OPTIONS'].includes(verb);
      if (write) writes.push(`${verb} ${new URL(to).pathname} ${postData ?? ''}`);
      if (opened.has(from.targetId) && params.frameId === from.targetId && params.resourceType === 'Document') opened.set(from.targetId, path(to));
      (write && !mayWrite(to)
        ? from.send('Fetch.failRequest', { requestId: params.requestId, errorReason: 'BlockedByClient' })
        : from.send('Fetch.continueRequest', { requestId: params.requestId })).catch(() => {});
    }
  });
  const nav = await page.send('Page.navigate', { url }).catch((e) => ({ errorText: e.code ? `no answer in ${o.timeout / 1000} s` : e.message }));
  if (!nav.errorText) await load;
  clearTimeout(slow);
  slow = null; // 창을 비울 때 오는 소식에 다시 걸리지 않게
  if (nav.errorText) throw new Error(`Could not open ${url}: ${nav.errorText}`);

  const call = async (fn, ...args) => {
    const { result, exceptionDetails } = await page.send('Runtime.evaluate', {
      expression: `window.__imeCheck.${fn}(${args.map((a) => JSON.stringify(a) ?? 'undefined').join(',')})`, returnByValue: true,
    });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
    return result.value;
  };
  // 화면이 두 번 잇달아 같고 받아오는 것이 없으면 다 움직인 것으로 본다.
  // 치고 난 뒤(typed)에는 화면이 미뤄 둔 일까지 기다린다. 저절로 바뀌는 숫자(시계)는 같은지 볼 때 뺀다.
  const settle = async (typed) => {
    let last;
    for (const from = Date.now(); ;) {
      await sleep(o.settle);
      const { waiting, loose: free, ...s } = await call('state').catch((e) => { if (e.code) throw e; return {}; });
      if (o.ticks?.size && s.page) s.page = s.page.replace(NUMBER, '#');
      const now = s.page === undefined ? undefined : JSON.stringify(s);
      const same = now !== undefined && now === last;
      const spent = Date.now() - from;
      last = now;
      if (typed ? spent >= PATIENCE : spent >= 2000) return;
      // 기다리던 일이 막 끝났으면 그 결과가 그려질 틈을 준다. 그때부터 다시 두 번 같아야 한다.
      if (inflight.size || (typed && waiting)) { last = undefined; continue; }
      if (typed && (free || loose) && spent < FLOOR) continue;
      if (same || spent >= 2000) return;
    }
  };
  await settle();
  for (const s of o.click) {
    if (!await call('click', s)) throw new Error(`Nothing matches --click ${s}`);
    await settle();
  }
  // 글 칸이 늦게 그려지는 화면이 많다. 필요한 만큼 나타날 때까지 기다린다.
  // need 를 모르면(첫 방문) 칸이 하나 이상이고 한동안 더 늘지 않을 때까지 지켜본다.
  let count = -1;
  const seen = [];
  for (let end = Date.now() + o.wait, since = Date.now(); Date.now() < end; await settle()) {
    const now = (await call('list', o.selector)).length;
    if (need === undefined && now) seen.push((await call('state', true)).parts);
    if (need !== undefined ? now >= need : now && now === count && Date.now() - since >= o.watch) break;
    if (now !== count) since = Date.now();
    count = now;
  }
  if (need === undefined) giveUp(ENDLESS);
  // 여기까지의 요청은 화면을 여느라 보낸 것이다.
  writes.length = 0;
  return {
    page, call, settle, seen,
    snapshot: async () => {
      const s = await call('state', true);
      return { ...s, loose: loose || s.loose, opened: [...opened.values()].join(' | '), writes: [...writes] };
    },
  };
}

// 숫자 한 덩어리. 시각(12:00:01)이나 소수(3.5)도 하나로 본다.
const NUMBER = /\d+(?:[.,:]\d+)*/g;
const words = (s) => s.match(/\d+(?:[.,:]\d+)*|[^\d\s]+/g) ?? [];
// 몇째인지를 뺀 자리의 모양. 숫자가 든 id 는 앱이 줄마다 새로 붙인 것(uuid, row-12)일 수 있어 같은 모양으로 본다.
const list = (p) => p.replace(/\[\d+\]/g, '').replace(/#[^>]*\d[^>]*/g, '#');

const same = (xs) => xs.every((x) => x === xs[0]);
const bare = (s) => String(s).replace(NUMBER, '#');

/** 기준을 여러 번 한 글(xs)에서 스스로 바뀐 낱말만 빼고, 나머지가 y 와 같은지 본다. */
const alike = (xs, y, pieces) => {
  const all = xs.map(words);
  const b = words(y);
  // 낱말 수부터 달라 짝을 지을 수 없으면 친 글자가 어디에 몇 번 나오는지만 본다.
  if (!same([...all, b].map((a) => a.length))) return !same(xs.map(pieces)) || pieces(y) === pieces(xs[0]);
  return b.every((w, i) => !same(all.map((a) => a[i])) || w === all[0][i]);
};

/**
 * 아무것도 치지 않았는데 바뀐 곳들. 숫자만 바뀌는 곳(ticks)에서는 숫자를 견주지 않고,
 * 글이 times 번 넘게 바뀌는 곳(moving)은 아예 견주지 않는다. 화면을 여는 동안에는 "불러오는 중"처럼 한 번 바뀌는 글이 많다.
 */
const findTicks = (o, seen, times = 0) => {
  const maps = seen.map((p) => new Map(p));
  const turns = new Map();
  for (const [i, m] of maps.entries()) {
    for (const [p, t] of m) {
      if (!i || !maps[i - 1].has(p) || maps[i - 1].get(p) === t) continue;
      o.ticks.add(p);
      if (bare(maps[i - 1].get(p)) !== bare(t)) turns.set(p, (turns.get(p) ?? 0) + 1);
    }
  }
  for (const [p, n] of turns) if (n > times) o.moving.add(p);
};

/**
 * 글을 바꾸지 않는 키를 하나 누른 앞(from)과 뒤(to)를 견줘, 그 키에 바뀐 자리를 echoes 에 적는다. 누른 키를 적어 보여 주는 기록 창이 그렇다.
 * 기록이 줄마다 요소 하나이면 키마다 줄이 는다. 새 줄은 형제들과 한 묶음으로 rows 에 세어 둔다.
 * 숫자만 바뀐 것은 시계일 수 있어 적지 않는다.
 */
const findEchoes = (echoes, rows, from, to) => {
  for (const [k, a, b] of [['page', from.parts, to.parts], ['others', from.others, to.others]]) {
    const old = new Map(a);
    const paths = [...old.keys()];
    const grown = new Set();
    for (const [p, t] of b) {
      if (old.has(p)) { if (bare(old.get(p)) !== bare(t)) echoes.add(`${k} ${p}`); continue; }
      echoes.add(`${k} ${p}`);
      // 새로 생긴 요소가 어디부터인지 찾고, 같은 이름의 형제가 전부터 있었으면 목록에 줄이 는 것이다.
      let up = '';
      for (const s of p.slice(1).split('>')) {
        const here = `${up}>${s}`;
        if (paths.some((q) => q === here || q.startsWith(`${here}>`))) { up = here; continue; }
        const row = `${up}>${s.match(/^[^[#]+/)[0]}`;
        if (paths.some((q) => q.startsWith(`${row}[`) || q.startsWith(`${row}#`))) grown.add(`${k} ${row}`);
        break;
      }
    }
    for (const r of grown) rows.set(r, (rows.get(r) ?? 0) + 1);
  }
};

/**
 * 새 창에서 한 가지 방법으로 치고, 치기 전(start)과 끝난 뒤의 모습을 돌려준다.
 * watch 를 주면 그 뒤로 저절로 바뀌는 곳을 찾아 적어 둔다. nudges 를 주면 그 뒤로 하나씩 더 해 보고 그때마다의 모습을 nudged 로 돌려준다. swaps 를 주면 커서를 둔 칸이 새 칸으로 바뀌기를 기다렸다가 새 칸에 친다.
 */
async function run(chrome, url, o, field, act, { watch, nudges = [], swaps } = {}) {
  const tab = await open(chrome, url, o, field.total);
  try {
    const start = await tab.snapshot();
    if (!await tab.call('focus', o.selector, field.index, field.label, field.nth)) return null;
    if (swaps) {
      await tab.settle(true);
      if (!await tab.call('refocus', o.selector, field.index)) return null;
    }
    await act(tab.page);
    await tab.settle(true);
    const s = await tab.snapshot();
    if (watch) {
      const seen = [s.parts];
      for (let i = 0; i < 3; i++) { await sleep(WATCH / 3); seen.push((await tab.snapshot()).parts); }
      findTicks(o, seen);
    }
    const nudged = [];
    for (const nudge of nudges) { await nudge(tab.page); await tab.settle(); nudged.push(await tab.snapshot()); }
    return { ...s, start, nudged };
  } finally { await tab.page.close(); }
}

async function checkField(chrome, url, o, field) {
  const { text } = o;
  const after = (end, k, win) => async (p) => end(p, await composeAll(p, text), k, win);
  const thenPress = (type, k) => async (p) => { await type(p); await press(p, k); };
  const keys = (p) => plain(p, text);
  const typo = (p) => plainWithTypo(p, text);
  const none = after(endings.none);
  const acts = {
    keys, none, typo,
    keysEnter: thenPress(keys, KEYS.enter), typoEnter: thenPress(typo, KEYS.enter), noneEnter: thenPress(none, KEYS.enter),
    ja: after(endings.ja, KEYS.enter), safari: after(endings.safari, KEYS.enter), ko: after(endings.ko, KEYS.enter),
    cancel: after(endings.cancel), escape: after(endings.cancel, KEYS.escape), up: after(endings.ja, KEYS.up), down: after(endings.ja, KEYS.down),
    keysTab: thenPress(keys, KEYS.tab), typoTab: thenPress(typo, KEYS.tab), koTab: after(endings.ko, KEYS.tab), jaTab: after(endings.ja, KEYS.tab),
    // 같은 순서의 윈도우 크롬 모양
    winJa: after(endings.ja, KEYS.enter, true), winKo: after(endings.ko, KEYS.enter, true), winEscape: after(endings.cancel, KEYS.escape, true),
    winKoTab: after(endings.ko, KEYS.tab, true), winJaTab: after(endings.ja, KEYS.tab, true),
    erasePlain: (p) => erasePlain(p, text), eraseComposed: (p) => eraseComposed(p, text),
  };
  for (const k of ['comma', 'space']) {
    Object.assign(acts, {
      [`keys ${k}`]: thenPress(keys, KEYS[k]), [`typo ${k}`]: thenPress(typo, KEYS[k]),
      [`win ${k}`]: after(endings.ko, KEYS[k], true), [`joined ${k}`]: after(endings.joined, KEYS[k]),
    });
  }
  // 창이 한 번 멈추면 남은 방법도 멈출 것이다. 하나하나 기다리지 않는다.
  let frozen;
  // 커서가 들어온 뒤에야 검색 추천 같은 것을 불러와 칸을 새 칸으로 바꿔 끼우는 화면이 있다. 치는 도중에 바뀌면
  // 빨리 친 쪽과 늦게 친 쪽의 끝이 달라 헛짚고, 친 글이 안 보여 진짜 버그는 놓친다. 그런 화면에서는 다 바뀐 다음에 친다.
  // 끝났을 때 칸이 사라졌으면 커서만 두어도 사라지는지 한 번 본다. 아니면 키 때문에 사라진 것이므로 그대로 견준다.
  let swaps;
  const go = async (name, more) => {
    if (frozen) throw frozen;
    try {
      const known = await swaps;
      const r = await run(chrome, url, o, field, acts[name], { ...more, swaps: known });
      if (known || r?.value !== GONE) return r;
      swaps ??= run(chrome, url, o, field, () => {}).then((s) => s?.value === GONE);
      return await swaps ? await run(chrome, url, o, field, acts[name], { ...more, swaps: true }) : r;
    } catch (e) { if (e.code === 'NO_ANSWER') frozen = e; throw e; }
  };
  const runs = {}; // 방법마다 해 본 것들
  // 치기만 해도 나가는 요청(입력 중 알림, 자동 저장)은 키 하나에 하나씩 더 나간다. 그런 종류는 횟수를 세지 않고,
  // 안에 든 숫자(커서 자리, 시각)도 견주지 않는다. 글이 끝까지 갔는지만 본다.
  const routine = new Set();
  const typed = new RegExp(`[${text.replace(/[\\\]^-]/g, '\\$&')}]+`, 'g');
  const pieces = (s) => (s.match(typed) ?? []).join(' ');
  const view = (r) => {
    if (!r) return r;
    const last = new Map(r.writes.map((w) => [kind(w), w]));
    const extra = r.writes.filter((w) => !routine.has(kind(w))).length;
    const placed = (s) => ({
      page: new Map(s.parts.map(([p, t]) => [p, o.ticks.has(p) ? bare(t) : t])),
      ...Object.fromEntries(['others', 'controls', 'marks'].map((k) => [k, new Map(s[k].map(([p, t]) => [p, t]))])),
    });
    return {
      ...r, at: placed(r), before: placed(r.start), names: new Map(r.controls.map(([p, , name]) => [p, name])),
      went: ['this field', 'nothing'].includes(r.focus) ? 'no other field' : r.focus,
      requests: extra, routine: r.writes.length - extra,
      sent: [...last.keys()].sort().map((k) => (routine.has(k) ? bare(last.get(k)) : last.get(k))).join(' | '),
    };
  };
  const get = async (name, n = 0) => view(await ((runs[name] ??= [])[n] ??= go(name)));

  const results = [];
  const shaky = new Set();
  const once = new Map();
  // 저절로 바뀐 자리(text)와 저절로 생기고 사라지는 자리(lists). 같은 방법을 되풀이했는데 다르면 앱이 저절로 하는 일이다.
  const noise = { text: new Set(), lists: new Set() };
  // 받은 입력 신호를 적어 보여 주는 자리. 한글은 신호의 수와 종류가 달라 그 글이 늘 다르다. 버그가 아니다.
  const echoes = new Set();
  const rows = new Map();
  const echo = (k, p) => echoes.has(`${k} ${p}`) || [...rows].some(([r, n]) => n > 1 && (`${k} ${p}`.startsWith(`${r}[`) || `${k} ${p}`.startsWith(`${r}#`)));
  const noisy = (k, p) => echo(k, p) || noise.lists.has(`${k} ${list(p)}`) || noise.text.has(`${k} ${p}`) || (k === 'page' && o.moving.has(p));
  const places = (k, rs) => new Set(rs.flatMap((r) => [...r.at[k].keys()]));
  /** 한 자리의 글. old 는 치기 전 그대로라는 뜻이다. 열 때마다 다른 글도 그대로 있으면 같은 것으로 본다. */
  const spot = (r, k, p) => { const now = r.at[k].get(p); return { now, old: now !== undefined && now === r.before[k].get(p) }; };
  const steady = (xs) => same(xs.map((x) => x.now)) || xs.every((x) => x.old);
  const fits = (xs, y) => {
    if (xs.some((x) => x.now === y.now) || (y.old && xs.some((x) => x.old))) return true;
    return !steady(xs) && (typeof y.now !== 'string' || alike(xs.map((x) => x.now), y.now, pieces));
  };
  const learn = (groups) => {
    for (const k of PLACED) {
      for (const g of groups) {
        for (const p of places(k, g)) {
          const xs = g.map((r) => spot(r, k, p));
          if (xs.some((x) => x.now === undefined)) noise.lists.add(`${k} ${list(p)}`);
          else if (!steady(xs) && !same(xs.map((x) => bare(x.now)))) noise.text.add(`${k} ${p}`);
        }
      }
    }
  };
  /** 치기 전부터 있다 없다 하는 자리. 글만 다른 것은 spot 의 old 로 가려진다. */
  const learnStarts = (rs) => {
    for (const k of PLACED) {
      for (const p of new Set(rs.flatMap((r) => [...r.before[k].keys()]))) if (!rs.every((r) => r.before[k].has(p))) noise.lists.add(`${k} ${list(p)}`);
    }
  };

  /**
   * 기준을 여러 번 한 것(as)과 견줄 방법을 여러 번 한 것(bs)에서 다른 곳을 찾는다.
   * all 은 기준은 늘 같았고 견줄 방법은 한 번도 맞지 않은 것, some 은 맞을 때도 있었던 것이다.
   */
  const judge = (as, bs, only) => {
    const all = {}, some = {}, missed = {}; // missed 는 다른 곳마다 몇 번째에 달랐는지
    const put = (k, xs, ys, show = [xs[0].now, ys.find((y) => !fits(xs, y))?.now], where = k) => {
      const bad = [...ys.keys()].filter((i) => !fits(xs, ys[i]));
      if (!steady(xs)) shaky.add(where);
      if (bad.length) (bad.length === ys.length ? all : steady(xs) ? some : {})[k] = { expected: show[0], actual: show[1] };
      missed[k] = [new Set(bad)];
    };
    const rs = [...as, ...bs];
    for (const k of only) {
      const moved = !same(rs.map((r) => r.start[k])); // 치기 전부터 달랐다
      if (!PLACED.includes(k)) {
        if (moved && k in rs[0].start) shaky.add(k);
        // 칸에 이미 다른 글이 들어 있었으면 끝난 뒤의 글도 다를 수밖에 없다.
        if (moved && k === 'value') continue;
        const one = (r) => ({ now: r[k], old: k in r.start && r[k] === r.start[k] });
        put(k, as.map(one), bs.map(one));
        continue;
      }
      const calm = ![...noise.text, ...noise.lists, ...echoes].some((n) => n.startsWith(`${k} `)) && !(k === 'page' && (o.ticks.size || o.moving.size || moved));
      if (!calm) shaky.add(k);
      // 저절로 바뀌는 곳이 없으면 화면 글을 통째로 견준다.
      if (k === 'page' && calm && same(as.map((r) => r.page))) {
        put(k, as.map((r) => ({ now: r.page })), bs.map((r) => ({ now: r.page })));
        continue;
      }
      const found = { all: [], some: [] };
      missed[k] = [];
      for (const p of places(k, rs)) {
        if (noisy(k, p)) continue;
        const [xs, ys] = [as, bs].map((l) => l.map((r) => spot(r, k, p)));
        if (xs.some((x) => x.now === undefined) && xs.some((x) => x.now !== undefined)) { shaky.add(k); continue; }
        if (!steady(xs)) shaky.add(k);
        const bad = ys.filter((y) => !fits(xs, y));
        if (!bad.length) continue;
        const of = rs.map((r) => r.names.get(p)).find(Boolean);
        const say = (t) => (t === undefined ? '' : k === 'controls' ? `${of} ${t}` : k === 'others' ? `${of} has "${t}"` : t);
        if (steady(xs)) missed[k].push(new Set([...ys.keys()].filter((i) => !fits(xs, ys[i]))));
        if (bad.length === ys.length || steady(xs)) found[bad.length === ys.length ? 'all' : 'some'].push([say(xs[0].now), say(bad[0].now)]);
      }
      for (const [kindOf, into] of [['all', all], ['some', some]]) {
        if (found[kindOf].length) into[k] = Object.fromEntries(['expected', 'actual'].map((side, i) => [side, found[kindOf].map((f) => f[i]).filter(Boolean).join(k === 'page' ? ' ' : ' | ')]));
      }
      // 자리로 짝지을 수 없는 곳이 있으면, 치고 나서 바뀐 글에 친 글자가 몇 번 나오는지도 본다.
      if (k === 'page' && !all.page && shaky.has(k)) {
        const shows = (r) => ({ now: [...r.at.page.keys()].filter((p) => !o.moving.has(p) && !noise.text.has(`page ${p}`) && !echo('page', p) && !spot(r, k, p).old).map((p) => pieces(r.at.page.get(p))).filter(Boolean).join(' ') });
        if (same(as.map((r) => shows(r).now))) put('pieces', as.map(shows), bs.map(shows), undefined, 'page');
      }
    }
    return { all, some, missed };
  };

  /**
   * 두 방법의 끝이 같은지 본다. 다르면 두 방법을 TRIES 번씩, 가끔만 다르면 MORE 번씩 되풀이하고, 달랐던 것과 몇 번 달랐는지를 돌려준다.
   * least 는 처음부터 몇 번씩 할지. 시간에 따라 다른 버그는 첫 번째에 우연히 맞기도 한다.
   * redo 는 기준을 다시 할 때 섞어 쓸 방법이다. 글은 같고 입력 신호 수만 다르게 치면(typo) 신호를 세는 화면도 가려낸다.
   */
  const watched = new Map();
  /**
   * 한 방법으로 친 뒤 아무 일도 하지 않는 키를 눌러, 그 키에도 바뀌는 자리를 찾는다. 조합하지 않고 친 쪽에서만 해 본다.
   * 글만 친 화면(keys)에서는 한 글자를 더 쳤다 지워 보기도 한다. 글이 바뀐 신호만 적는 곳이 있다. 칸의 글이 그대로 돌아왔을 때만 믿는다.
   */
  const nudged = new Map();
  const listen = (name) => nudged.get(name) ?? nudged.set(name, (async () => {
    const retype = (p) => erasePlain(p, text);
    const [shift, control] = [KEYS.shift, KEYS.control].map((k) => (p) => press(p, k));
    const r = await go(name, { nudges: name === 'keys' ? [shift, retype, control, retype] : [shift, control] });
    let last = r;
    for (const now of r?.nudged ?? []) {
      if (now.value === last.value && now.url === last.url) findEchoes(echoes, rows, last, now);
      last = now;
    }
  })()).get(name);
  const compare = async (id, base, act, only, redo = base, least = 1) => {
    const names = (n) => (n % 2 || redo === base ? [redo, redo === base ? n : n >> 1] : [base, n >> 1]);
    const tries = async (count) => {
      const rounds = await Promise.all(Array.from({ length: count }, (_, n) => {
        const two = [() => get(...names(n)), () => get(act, n)];
        // 서버에 남은 것이 늘 한쪽에만 보이지 않게, 먼저 하는 쪽을 번갈아 바꾼다.
        if (n % 2) { const b = two[1](); return Promise.all([two[0](), b]); }
        return Promise.all(two.map((f) => f()));
      }));
      if (rounds.some((r) => r.some((x) => !x))) return null;
      const [as, bs] = [0, 1].map((i) => rounds.map((r) => r[i]));
      learnStarts([...as, ...bs]);
      const groups = [base, ...(redo === base ? [] : [redo])].map((name) => as.filter((_, n) => names(n)[0] === name));
      learn(groups);
      return { as, bs, ...judge(as, bs, only) };
    };
    const search = async () => {
      for (const count of [1, 2, TRIES, MORE]) {
        if (count < least) continue;
        const r = await tries(count);
        if (!r) return null;
        const always = Object.keys(r.all).length > 0;
        if (always && count < TRIES) continue;
        const found = always ? { changed: r.all, seen: { tries: count, of: count }, r } : partly(r, count);
        if (!found) return null;
        // 기준은 늘 같은데 견줄 방법만 가끔 맞으면, 맞은 쪽이 우연일 수 있다(시간에 따라 다른 버그). 절반 넘게 달랐으면 더 해 본다.
        if (always || (count === MORE && found.seen.tries >= ENOUGH)) return found;
        if (count < MORE && found.seen.tries * 2 >= count) continue;
        note(id, found, count);
        return null;
      }
    };
    let found = await search();
    if (!found) return null;
    // 다르다고 말하기 전에, 그 자리가 아무 일도 하지 않는 키에도 바뀌는 곳인지 본다. 그런 자리를 빼고도 다르면 문제다.
    if (['page', 'pieces', 'others'].some((k) => k in found.changed)) {
      await listen('keys');
      if (echoes.size) { await listen(base); found = await search(); }
      if (!found) return null;
    }
    // 화면 글에서 숫자만 다르거나 친 글자와 상관없는 글이 다르면, 저절로 바뀌는 곳일 수 있다. 손을 떼고 지켜본 다음 다시 견준다.
    const { r, changed: { page } } = found;
    if (!page || (bare(page.expected) !== bare(page.actual) && pieces(page.expected + page.actual))) return found;
    const known = o.ticks.size + o.moving.size;
    await Promise.all([[base, r.as[0]], [act, r.bs[0]]].map(([name, seen]) => seen.loose && (watched.get(name) ?? watched.set(name, go(name, { watch: true })).get(name))));
    return o.ticks.size + o.moving.size === known ? found : search();
  };
  /** 기준은 늘 같았고 견줄 방법은 어떤 때만 달랐던 것. 몇 번 달랐는지는 여러 자리를 모아 센다. 시간에 따라 다르게 틀리는 버그가 있다. */
  const partly = (r, count) => {
    // 숫자만 어쩌다 달랐다면 되풀이되는 타이머가 하는 일이기 쉽다. 적어 둘 만한 것이 아니다.
    const kept = Object.entries(r.some).filter(([, c]) => !(r.as[0].loose && bare(c.expected) === bare(c.actual)));
    if (!kept.length) return null;
    // 한 번씩만 다른 곳이 여럿인 것은 할 때마다 새로 지은 id 같은 것이다. 모아서 "자주 다르다"고 세지 않는다.
    const places = kept.flatMap(([k]) => r.missed[k]).filter((s) => s.size);
    const again = count > 2 ? places.filter((s) => s.size > 1) : places;
    return { changed: Object.fromEntries(kept), seen: { tries: again.length ? new Set(again.flatMap((s) => [...s])).size : 1, of: count }, r };
  };
  /** 모자라면 문제로 치지 않고 적어 둔다. */
  const note = (id, { changed, seen }, count) => {
    if (count > 1 && !(once.get(id)?.seen.tries > seen.tries)) once.set(id, { seen, changed });
  };
  /**
   * 같은 검사를 키 모양마다 한다. 한 모양에서라도 다르면 문제다.
   * 달랐던 모양(platforms)과 보냈는데 같았던 모양(notSeenOn)을 붙여 돌려준다.
   */
  const shapes = async (mac, win) => {
    const found = await Promise.all([mac, win]);
    const hit = found.find(Boolean);
    const names = (yes) => [MAC, WIN].filter((_, i) => !found[i] !== yes);
    return hit ? { ...hit, platforms: names(true), notSeenOn: names(false) } : null;
  };
  const add = (id, found, level = 'error') => {
    const { did, message, fix, platforms } = CHECKS[id];
    results.push({
      id, ok: !found, level, ...(found && {
        typed: `${text}${did ? `, then ${did}` : ''}`, message, fix,
        platforms: found.platforms ?? platforms, ...(found.notSeenOn?.length && { notSeenOn: found.notSeenOn }), seen: found.seen, changed: found.changed,
      }),
    });
    return !found;
  };

  const look = async () => {
    const [k0, n0] = await Promise.all([get('keys'), get('none')]);
    if (!k0 || !n0) return { skipped: 'could not focus this field' };
    for (const w of [...k0.writes, ...n0.writes]) routine.add(kind(w));
    // 영어처럼 쳐도 다 들어가지 않으면 길이나 글자를 막는 칸이다. 그때는 조합한 글도 똑같이 막히는지만 본다.
    const times = (s) => s.split(text).length;
    const takes = k0.value.includes(text) || times(k0.page) > times(k0.start.page);
    if (!takes) {
      add('filter', await compare('filter', 'keys', 'none', ['value']));
      if (![...text].some((ch) => k0.value.includes(ch))) return results[0].ok ? { note: 'does not accept Korean text' } : {};
    }
    const typingOk = takes ? add('typing', await compare('typing', 'keys', 'none', ['value', 'interrupted'])) : results[0].ok;
    // 글자부터 깨지면 뒤의 결과도 따라 달라진다. 같은 버그를 두 번 말하지 않는다.
    const caughtUp = typingOk && add('stale', await compare('stale', 'keys', 'none', ACROSS.filter((k) => k !== 'value'), 'typo'));

    const enterActs = async () => {
      const [k, e] = await Promise.all([get('keys'), get('keysEnter')]);
      if (!e) return false;
      learnStarts([k, e]);
      return Object.keys(judge([k], [e], SAME).all).length > 0;
    };
    const enter = async () => {
      if (!await enterActs()) return;
      const koEnter = (act) => compare('ko', 'noneEnter', act, SAME, 'noneEnter', 2).then((c) => c ?? compare('ko', 'keysEnter', act, ACROSS, 'typoEnter', 2));
      const [ja, safari, ko] = await Promise.all([
        shapes(compare('ja', 'none', 'ja', SAME, 'none', 2), compare('ja', 'none', 'winJa', SAME, 'none', 2)), compare('safari', 'none', 'safari', SAME),
        typingOk ? shapes(koEnter('ko'), koEnter('winKo')) : null,
      ]);
      add('ja', ja);
      add('safari', safari, 'warning');
      // 글자부터 깨졌으면 Enter 결과는 따로 말하지 않는다.
      if (typingOk) add('ko', ko);
    };
    // 쉼표나 띄어쓰기가 글자로만 들어가는 칸이면 볼 것이 없다.
    // 맥 크롬은 마지막 글자와 한 덩어리로(joined), 윈도우 크롬은 'Process' 뒤에 진짜 키가 따로 온다(win).
    const split = async (k) => {
      const [plainly, pressed] = await Promise.all([get('keys'), get(`keys ${k}`)]);
      if (!pressed || pressed.value === plainly.value + KEYS[k].text) return null;
      return { found: await shapes(compare('split', `keys ${k}`, `joined ${k}`, ACROSS, `typo ${k}`), compare('split', `keys ${k}`, `win ${k}`, ACROSS, `typo ${k}`)) };
    };
    const splits = async () => {
      if (!typingOk || !takes) return;
      const tried = (await Promise.all([split('comma'), split('space')])).filter(Boolean);
      // 쉼표와 띄어쓰기 가운데 더 많은 모양에서 다른 쪽을 말한다.
      const worst = tried.filter((x) => x.found).sort((a, b) => b.found.platforms.length - a.found.platforms.length)[0] ?? tried[0];
      if (worst) add('split', worst.found);
    };
    // 한국어 Tab(조합이 끝나고 진짜 Tab 이 온다)이 멀쩡할 때만, 입력기만 쓰는 Tab(일본어식. 진짜 Tab 은 오지 않는다)을 따로 본다.
    const tabs = async () => {
      if (!caughtUp) return {};
      const leave = await shapes(compare('leave', 'keysTab', 'koTab', leaving(ACROSS), 'typoTab'), compare('leave', 'keysTab', 'winKoTab', leaving(ACROSS), 'typoTab'));
      return leave ? { leave } : { leave, jaTab: await shapes(compare('jaTab', 'none', 'jaTab', leaving(SAME)), compare('jaTab', 'none', 'winJaTab', leaving(SAME))) };
    };
    const [escape, up, down, erase, tab] = await Promise.all([
      shapes(compare('escape', 'cancel', 'escape', SAME), compare('escape', 'cancel', 'winEscape', SAME)), compare('arrow', 'none', 'up', SAME), compare('arrow', 'none', 'down', SAME),
      caughtUp ? compare('erase', 'erasePlain', 'eraseComposed', ACROSS) : null,
      tabs(), enter(), splits(),
    ]);
    add('escape', escape);
    add('arrow', up ?? down);
    if (caughtUp) add('erase', erase);
    if (caughtUp) add('leave', tab.leave);
    // 맥의 어느 입력기가 Tab 을 가져가는지는 확인한 출처가 없다. 맥 모양에서만 다르면 주의로 알린다.
    if ('jaTab' in tab) add('jaTab', tab.jaTab, tab.jaTab?.platforms.includes(WIN) ? 'error' : 'warning');
    return { enter: await enterActs() };
  };

  let end;
  try { end = await look(); } catch (e) {
    await Promise.allSettled([...Object.values(runs).flat(), ...watched.values()]);
    if (!frozen) throw e;
    end = { skipped: `the page stopped answering for ${o.timeout / 1000} s while it was being typed into`, frozen: true };
  }
  if (o.ticks.size || o.moving.size) shaky.add('page');
  for (const r of results) if (!r.ok) once.delete(r.id);
  const pings = (await Promise.all(Object.keys(runs).map((k) => get(k).catch(() => null)))).some((r) => r?.routine);
  return {
    field: field.label, ...end, results,
    ...(shaky.size && { unstable: [...shaky] }),
    ...(once.size && { once: Object.fromEntries(once) }),
    ...(pings && { routine: true }),
  };
}

/**
 * @param {string} url 검사할 화면
 * @param {{text?:string, selector?:string, click?:string[], allowWrites?:boolean, settle?:number, timeout?:number, wait?:number, watch?:number, strict?:boolean, max?:number, chrome?:object}} [options] chrome 은 launch() 로 미리 켠 것. 여러 화면을 볼 때 빠르다. timeout 은 화면이 답하기를 기다리는 시간(밀리초)
 */
export async function check(url, { chrome: shared, ...options } = {}) {
  const local = LOCAL.test(new URL(url).hostname) || url.startsWith('file:') || url.startsWith('data:');
  const o = { text: DEFAULT_TEXT, click: [], settle: 120, timeout: 30000, wait: 5000, watch: 1500, max: 10, ...options, local, ticks: new Set(), moving: new Set(), endless: new Set() };
  const chrome = shared ?? await launch();
  try {
    const first = await open(chrome, url, o);
    let labels, unchecked;
    try { labels = await first.call('list', o.selector); unchecked = await first.call('unchecked', o.selector); } finally { await first.page.close(); }
    findTicks(o, first.seen, 1);
    const fields = [];
    for (const [index, label] of labels.slice(0, o.max).entries()) {
      const nth = labels.slice(0, index).filter((l) => l === label).length;
      fields.push(await checkField(chrome, url, o, { index, label, nth, total: labels.length }));
    }
    const skipped = fields.filter((f) => f.skipped).length;
    const checked = fields.length - skipped;
    return {
      url, text: o.text, fields, checked, skipped, left: Math.max(0, labels.length - o.max),
      // 보지 않는 종류의 칸(email, number 등)과, 끝내 다 받지 못한 것의 주소
      unchecked, ...(o.unfinished && { unfinished: o.unfinished }),
      // 하나도 못 봤거나 치다가 멈춘 칸이 있으면 통과가 아니다.
      ok: checked > 0 && !fields.some((f) => f.frozen) && fields.every((f) => f.results.every((r) => r.ok || (r.level === 'warning' && !o.strict))),
    };
  } finally { if (!shared) await chrome.close(); }
}
