// 설치된 크롬을 켜고 CDP(크롬 원격 조종)로 말하는 가장 작은 층. 의존성 없음.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// 한 번에 쓰는 창의 수.
const TABS = 6;
// 크롬에게 시킨 일 하나를 기다리는 시간. 이보다 오래 답이 없으면 멈춘 것으로 본다.
const LIMIT = 30000;
// 기다리는 시간이 남았다고 프로그램이 안 끝나면 안 되므로 unref 한다.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms).unref());

export function findChrome() {
  const e = process.env;
  const list = [
    e.CHROME_PATH,
    ...[e.PROGRAMFILES, e['PROGRAMFILES(X86)'], e.LOCALAPPDATA].filter(Boolean).flatMap((d) => [
      join(d, 'Google/Chrome/Application/chrome.exe'),
      join(d, 'Microsoft/Edge/Application/msedge.exe'),
    ]),
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  ];
  const hit = list.find((p) => p && existsSync(p));
  if (!hit) throw new Error('Chrome not found. Set CHROME_PATH to a Chrome, Chromium or Edge binary.');
  return hit;
}

// 임시 폴더의 주인을 적어 두는 표시. 갑자기 죽어서 남은 폴더를 다음에 켤 때 치우려고 쓴다.
const OWNER = 'ime-check-owner.json';
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code !== 'ESRCH'; } };
// 표시는 맨 나중에 지운다. 지우다 막혀도 표시가 남아 있어야 다음에 마저 치울 수 있다.
// 크롬이 꺼진 직후에는 윈도우가 파일을 잠깐 더 잡고 있다. rmSync 의 maxRetries 는 이때 다시 해 보지 않아서(확인함) 직접 되풀이한다.
const remove = (dir, tries = 1) => {
  const o = { recursive: true, force: true };
  for (;;) {
    try {
      for (const name of readdirSync(dir)) if (name !== OWNER) rmSync(join(dir, name), o);
      rmSync(dir, o);
      return;
    } catch (e) {
      if (--tries <= 0) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
    }
  }
};
/** 표시가 있고 그 주인이 죽은 폴더만 치운다. 표시가 없는 폴더는 누구 것인지 모르므로 건드리지 않는다. */
const sweep = () => {
  for (const d of readdirSync(tmpdir(), { withFileTypes: true })) {
    if (!d.isDirectory() || !d.name.startsWith('ime-check-')) continue;
    const dir = join(tmpdir(), d.name);
    try {
      const { pid, chrome } = JSON.parse(readFileSync(join(dir, OWNER), 'utf8'));
      if (pid > 0 && !alive(pid) && !(chrome > 0 && alive(chrome))) remove(dir);
    } catch { /* 표시가 없거나 아직 쓰는 중 */ }
  }
};

// Ctrl+C 로 멈추거나 process.exit() 로 끝나도 크롬과 임시 폴더를 남기지 않는다.
const live = new Set();
const SIGNALS = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 };
const quit = () => { for (const end of live) end(); };
const onSignal = (name) => {
  // 이 도구를 불러 쓰는 프로그램이 신호를 따로 받고 있으면 끝낼지는 그쪽이 정한다.
  const alone = process.listenerCount(name) <= 1;
  quit();
  if (alone) process.exit(SIGNALS[name]);
};
const guardExit = (on) => { for (const [name, f] of [['exit', quit], ...Object.keys(SIGNALS).map((n) => [n, onSignal])]) process[on ? 'on' : 'off'](name, f); };

export async function launch() {
  sweep();
  const dir = mkdtempSync(join(tmpdir(), 'ime-check-'));
  const own = (chrome) => writeFileSync(join(dir, OWNER), JSON.stringify({ pid: process.pid, chrome }));
  own();
  const args = ['--headless=new', '--mute-audio', '--no-first-run', '--no-default-browser-check',
    '--disable-gpu', '--disable-back-forward-cache', '--disable-features=SpareRendererForSitePerProcess', '--disable-extensions', '--disable-component-update', '--disable-background-networking', '--disable-sync',
    '--remote-debugging-pipe', `--user-data-dir=${dir}`, 'about:blank'];
  if (process.env.CI) args.unshift('--no-sandbox');
  // 윈도우에서는 크롬이 임시 파일을 따로 흘리므로 그것도 같은 폴더에 모은다.
  const env = process.platform === 'win32' ? { ...process.env, TEMP: dir, TMP: dir } : process.env;
  // 포트가 아니라 파이프로 말한다. 이 프로그램이 갑자기 죽어도 파이프가 끊기면 크롬이 스스로 닫힌다.
  const proc = spawn(findChrome(), args, { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32', env });
  const [, , , input, output] = proc.stdio;
  if (proc.pid) own(proc.pid);
  const gone = new Promise((r) => { proc.once('exit', r); proc.once('error', r); });
  // 크롬은 여러 프로세스다. 맨 위 하나만 끄면 나머지가 남아 메모리를 먹으므로 통째로 끈다.
  const killAll = () => {
    if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    else try { process.kill(-proc.pid, 'SIGKILL'); } catch { /* 이미 닫힘 */ }
  };

  const cleanUp = () => { try { remove(dir, 15); } catch { /* 다음에 켤 때 치운다 */ } };
  const end = () => { live.delete(end); if (proc.pid) killAll(); cleanUp(); };
  if (!live.size) guardExit(true);
  live.add(end);

  let id = 0;
  const waiting = new Map();
  const sessions = new Map(); // 붙어 있는 창·iframe·워커. sessionId → { tab, type, targetId, own, send }
  const tabs = new Map(); // browserContextId → tab
  const idle = [];
  const line = [];
  let open = 0;
  const receive = (data) => {
    const m = JSON.parse(data);
    if (m.id) {
      const w = waiting.get(m.id);
      waiting.delete(m.id);
      clearTimeout(w?.timer);
      if (m.error) w?.no(new Error(`${w.method}: ${m.error.message}`));
      else w?.ok(m.result);
    } else if (m.method === 'Target.attachedToTarget') attached(m.params);
    else if (m.method === 'Target.detachedFromTarget') {
      const from = sessions.get(m.params.sessionId);
      sessions.delete(m.params.sessionId);
      tell(from, m);
    } else tell(sessions.get(m.sessionId), m);
  };
  let rest = [];
  output.on('data', (chunk) => {
    let from = 0;
    for (let end; (end = chunk.indexOf(0, from)) >= 0; from = end + 1) {
      receive(Buffer.concat([...rest, chunk.subarray(from, end)]).toString());
      rest = [];
    }
    if (from < chunk.length) rest.push(chunk.subarray(from));
  });
  let closed = false;
  const lost = () => { closed = true; for (const w of waiting.values()) { clearTimeout(w.timer); w.no(new Error('Chrome closed.')); } waiting.clear(); };
  output.on('close', lost).on('error', lost);
  input.on('error', lost);
  const send = (method, params = {}, sessionId, limit = LIMIT) => new Promise((ok, no) => {
    if (closed) { no(new Error('Chrome closed.')); return; }
    const mine = ++id;
    const timer = setTimeout(() => { waiting.delete(mine); no(Object.assign(new Error(`${method}: no answer in ${limit / 1000} s`), { code: 'NO_ANSWER' })); }, limit);
    waiting.set(mine, { ok, no, method, timer });
    input.write(`${JSON.stringify({ id: mine, method, params, sessionId })}\0`);
  });

  /** 창에서 온 소식을 그 창을 쓰는 검사에게 넘긴다. */
  function tell(from, m) {
    if (!from?.tab) return;
    const { tab } = from;
    if (m.method === 'Page.frameNavigated') {
      const { url, parentId } = m.params.frame;
      if (/^https?:/.test(url)) { tab.origins.add(new URL(url).origin); if (from.own && !parentId) tab.tops.add(new URL(url).origin); }
      else if (url === 'about:blank' && from.own && !parentId) tab.blank?.();
    }
    // 쉬는 창에서 뒤늦게 나가는 요청은 볼 사람이 없으므로 모두 막는다.
    if (m.method === 'Fetch.requestPaused' && !tab.mine.size) from.send('Fetch.failRequest', { requestId: m.params.requestId, errorReason: 'BlockedByClient' }).catch(() => {});
    for (const l of tab.mine) l(m, from);
  }

  // 화면이 새로 만드는 것(새 창, 팝업, 다른 주소의 iframe, 워커)은 멈춘 채로 태어난다.
  // 요청을 가로채도록 해 놓은 다음에 움직이게 하므로, 첫 요청부터 빠짐없이 본다.
  async function attached({ sessionId, targetInfo: { targetId, type, browserContextId } }) {
    const tab = tabs.get(browserContextId);
    const from = {
      tab, type, targetId, own: type === 'page' && !!tab && !tab.targetId,
      send: (method, params) => send(method, params, sessionId, tab?.limit).catch((e) => { if (e.code === 'NO_ANSWER' && from.own) tab.stuck = true; throw e; }),
    };
    sessions.set(sessionId, from);
    const resume = () => from.send('Runtime.runIfWaitingForDebugger').catch(() => {});
    if (!tab) { resume(); return; }
    if (from.own) tab.targetId = targetId;
    else if (!tab.mine.size) { if (type === 'page') send('Target.closeTarget', { targetId }).catch(() => {}); return; }
    else for (const l of tab.mine) l({ method: 'Target.attachedToTarget' }, from);
    const quietly = (method, params) => from.send(method, params).catch(() => {});
    quietly('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
    quietly('Network.enable');
    if (type === 'page' || type === 'iframe') quietly('Page.enable');
    try {
      // 워커의 요청은 그것을 만든 창에서 함께 가로챈다(확인함). 워커에는 따로 켤 Fetch 가 없다.
      if (type !== 'worker') await from.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
      await resume();
      if (from.own) tab.ready(from);
    } catch (e) {
      // 가로챌 수 없는 것은 깨우지 않는다. 멈춰 있으면 아무것도 보내지 못한다.
      if (from.own) tab.failed(e);
    }
  }

  const late = sleep(20000).then(() => { throw new Error('Chrome started but did not answer.'); });
  try {
    await Promise.race([send('Browser.getVersion'), late]);
    await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
  } catch (e) { end(); if (!live.size) guardExit(false); throw e; } finally { late.catch(() => {}); }

  const newTab = async (setup, limit) => {
    const { browserContextId } = await send('Target.createBrowserContext');
    const tab = { limit, mine: new Set(), origins: new Set(), tops: new Set(), stuck: false };
    tabs.set(browserContextId, tab);
    const others = () => [...sessions.values()].filter((s) => s.tab === tab && !s.own);
    // 창을 닫을 때 화면이 마지막으로 보내는 것(pagehide 의 sendBeacon)이 있다. 창이 닫히면 가로채기도 풀리므로,
    // 스크립트를 먼저 끄고 닫는다.
    const mute = (list) => Promise.all(list.filter((s) => s.type === 'page' || s.type === 'iframe').map((s) => s.send('Emulation.setScriptExecutionDisabled', { value: true }).catch(() => {})));
    Object.assign(tab, {
      async dispose() {
        if (!tab.stuck) await mute([...sessions.values()].filter((s) => s.tab === tab));
        tabs.delete(browserContextId);
        await send('Target.disposeBrowserContext', { browserContextId }).catch(() => {});
      },
      /** 다음 검사가 빈 창에서 시작하게 비운다. 다 비울 수 없으면 false. */
      async empty() {
        // 화면이 스스로 다른 주소로 옮겨 갔으면 앞 주소의 sessionStorage 를 비울 길이 없다.
        if (tab.stuck || tab.tops.size !== 1) return false;
        await tab.send('Runtime.evaluate', { expression: 'try { sessionStorage.clear(); window.name = ""; } catch {}' });
        // Page.navigate 는 빈 화면이 자리 잡기 전에 답한다(확인함). 그 사이에 다음 주소로 가라고 하면 크롬이 그 요청에 끝내 답하지 않는 때가 있다.
        // 그래서 빈 화면이 자리 잡았다는 소식(Page.frameNavigated)까지 기다린다. 오지 않으면 이 창은 다시 쓰지 않는다.
        const landed = new Promise((ok) => { tab.blank = () => ok(true); });
        await tab.send('Page.navigate', { url: 'about:blank' });
        if (!await Promise.race([landed, sleep(tab.limit).then(() => false)])) return false;
        const extra = others();
        await mute(extra);
        await Promise.all(extra.filter((s) => s.type === 'page').map((s) => send('Target.closeTarget', { targetId: s.targetId }).catch(() => {})));
        await send('Storage.clearCookies', { browserContextId });
        for (const origin of tab.origins) await tab.send('Storage.clearDataForOrigin', { origin, storageTypes: 'local_storage,indexeddb,service_workers,cache_storage' });
        tab.origins.clear();
        tab.tops.clear();
        return true;
      },
    });
    try {
      const born = new Promise((ok, no) => { tab.ready = ok; tab.failed = no; });
      born.catch(() => {});
      await send('Target.createTarget', { url: 'about:blank', browserContextId });
      tab.send = (await born).send;
      await setup(tab.send);
      return tab;
    } catch (e) { await tab.dispose(); throw e; }
  };

  return {
    // 검사마다 쿠키와 저장소가 빈 창을 준다. 창을 새로 여는 것이 가장 느리므로, 다 쓴 창은 비워서 돌려 쓴다.
    // 받아 둔 파일(HTTP 캐시)은 남으므로 큰 화면을 여러 번 열어도 빠르다. setup 은 새 창에서 한 번만 돈다.
    async page(setup, limit = LIMIT) {
      if (open >= TABS) await new Promise((r) => line.push(r));
      else open++;
      const leave = () => { const next = line.shift(); if (next) next(); else open--; };
      try {
        const tab = idle.pop() ?? await newTab(setup, limit);
        tab.limit = limit;
        return {
          send: tab.send,
          on: (l) => tab.mine.add(l),
          async close() {
            const reuse = await tab.empty().catch(() => false);
            tab.mine.clear();
            if (reuse) idle.push(tab);
            else await tab.dispose();
            leave();
          },
        };
      } catch (e) { leave(); throw e; }
    },
    /** 화면이 열어 놓고 닫히지 않은 창의 수. 시험에서 쓴다. */
    async extras() {
      const { targetInfos } = await send('Target.getTargets');
      return targetInfos.filter((i) => i.type === 'page' && tabs.has(i.browserContextId) && tabs.get(i.browserContextId).targetId !== i.targetId).length;
    },
    async close() {
      send('Browser.close').catch(() => {});
      await Promise.race([gone, sleep(2000)]);
      if (proc.exitCode === null) {
        // 윈도우에서는 크롬이 닫히다 만 채로 남는 때가 있다(확인함). 통째로 끄고, 그래도 안 되면 기다리지 않는다.
        killAll();
        await Promise.race([gone, sleep(2000)]);
      }
      proc.unref();
      input.destroy();
      output.destroy();
      live.delete(end);
      if (!live.size) guardExit(false);
      cleanUp();
    },
  };
}
