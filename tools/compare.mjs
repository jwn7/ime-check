// 진짜 자판 기록을 이 도구가 보내는 순서와 나란히 놓는다.
//   node tools/compare.mjs field/keys/<기록>.json     끝나는 번호: 0 여덟 키 모두 같음, 1 다르거나 넘긴 키가 있음, 2 견주지 못함
// 보내는 순서는 말로 적어 두지 않고, 기록할 때 쓴 화면(record.html)에 src/type.js 로 실제로 보내서 얻는다.
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { launch } from '../src/index.js';
import { KEYS, composeAll, endings, eraseComposed } from '../src/type.js';
import { STEPS, platformOf, start } from './record.mjs';

const TEXT = '안녕';
const LEFT = { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37 };
const CODES = { enter: 'Enter', tab: 'Tab', escape: 'Escape', comma: 'Comma', space: 'Space', backspace: 'Backspace', down: 'ArrowDown', left: 'ArrowLeft' };
const after = (end, k) => async (page, win) => end(page, await composeAll(page, TEXT), k, win);
const ONE_SHAPE = '도구는 이 키를 맥 모양으로만 보낸다.';
// src/index.js 가 한국어 Enter·Tab·쉼표·띄어쓰기, 변환 취소 Escape, 화살표, 지우기를 보내는 방법 그대로다.
const SENT = {
  enter: { run: after(endings.ko, KEYS.enter) },
  tab: { run: after(endings.ko, KEYS.tab) },
  escape: { run: after(endings.cancel, KEYS.escape), note: '도구는 "변환 취소"(글자가 사라짐)로 보낸다.' },
  comma: { run: (page, win) => after(win ? endings.ko : endings.joined, KEYS.comma)(page, win) },
  space: { run: (page, win) => after(win ? endings.ko : endings.joined, KEYS.space)(page, win) },
  backspace: { run: (page) => eraseComposed(page, TEXT), note: `${ONE_SHAPE} '안녕' 이 아니라 첫 자음 'ㅇ' 만 치고 지우므로 글자(data)와 조합이 끝나는지는 원래 다르다.` },
  down: { run: (page) => after(endings.ja, KEYS.down)(page), note: ONE_SHAPE },
  left: { run: (page) => after(endings.ja, LEFT)(page), note: '도구는 이 키를 보내지 않는다. 아래 화살표와 같은 방법으로 보내 견준다.' },
};

/** 도구의 크롬으로 기록 화면을 열고 키마다 하나씩 보내, 화면이 받은 것을 돌려준다. */
export async function sentOrders(win) {
  const server = await start({ dir: null });
  let chrome;
  try {
    chrome = await launch();
    const one = async (id) => {
      const tab = await chrome.page((send) => Promise.all([send('Runtime.enable'), send('Emulation.setFocusEmulationEnabled', { enabled: true })]));
      try {
        const load = new Promise((loaded) => {
          tab.on(({ method, params }, from) => {
            if (method === 'Fetch.requestPaused') from.send('Fetch.continueRequest', { requestId: params.requestId }).catch(() => {});
            else if (method === 'Page.loadEventFired' && from.own) loaded();
          });
        });
        await tab.send('Page.navigate', { url: `${server.url}?step=${id}` });
        await load;
        await SENT[id].run(tab, win);
        return (await tab.send('Runtime.evaluate', { expression: 'window.recording', returnByValue: true })).result.value;
      } finally { await tab.close(); }
    };
    return Object.fromEntries(await Promise.all(STEPS.map(async (id) => [id, await one(id)])));
  } finally { await chrome?.close(); await server.close(); }
}

/** 기록에서 그 키가 일으킨 부분만 떼어 낸다. 앞 글자를 친 것과, 늦게 뗀 글자 키의 keyup 은 뺀다. */
export function part(events, code) {
  const k = events.findIndex((e) => e.type === 'keydown' && e.code === code);
  if (k < 0) return [];
  // 조합이 키보다 먼저 끝나는 브라우저도 있으므로, 마지막 글자가 들어간 바로 뒤부터 본다.
  const letter = events.slice(0, k).findLastIndex((e) => e.type === 'keydown');
  const typed = events.findIndex((e, i) => i > letter && i < k && e.type === 'input');
  return events.slice(letter >= 0 && typed >= 0 ? typed + 1 : k).filter((e) => !e.type.startsWith('key') || e.code === code);
}

const FIELDS = ['key', 'keyCode', 'isComposing', 'inputType', 'data'];
const differ = (a, b) => FIELDS.filter((f) => a[f] !== b[f]);

/** 두 순서를 나란히 맞춘다. 줄마다 { real, sent, differs }. 한쪽에만 있으면 다른 쪽이 비어 있다. */
export function align(real, sent) {
  const [n, m] = [real.length, sent.length];
  const best = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  const match = (i, j) => (real[i].type === sent[j].type ? best[i + 1][j + 1] + 10 - differ(real[i], sent[j]).length : -1);
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) best[i][j] = Math.max(match(i, j), best[i + 1][j], best[i][j + 1]);
  const rows = [];
  for (let i = 0, j = 0; i < n || j < m;) {
    if (i < n && j < m && match(i, j) === best[i][j]) { rows.push({ real: real[i], sent: sent[j], differs: differ(real[i], sent[j]) }); i++; j++; }
    else if (j >= m || (i < n && best[i + 1][j] === best[i][j])) rows.push({ real: real[i++], differs: ['extra'] });
    else rows.push({ sent: sent[j++], differs: ['missing'] });
  }
  return rows;
}

const show = (e) => {
  if (!e) return '(없음)';
  if (e.type.startsWith('key')) return `${e.type} ${JSON.stringify(e.key)} ${e.keyCode}${e.isComposing ? ' 조합중' : ''}`;
  if (e.type === 'blur') return e.type;
  return `${e.type}${e.inputType ? ` ${e.inputType}` : ''} ${JSON.stringify(e.data)}${e.isComposing ? ' 조합중' : ''}`;
};
// 한글은 두 칸을 차지한다.
const width = (s) => [...s].reduce((w, c) => w + (/[ㄱ-ㆎ가-힣]/.test(c) ? 2 : 1), 0);
const pad = (s, w) => s + ' '.repeat(Math.max(0, w - width(s)));

/** 기록 하나를 견준다. { text, differences } */
export async function compare(rec) {
  const platform = platformOf(rec.userAgent);
  const [os, browser] = platform.split('-');
  if (os !== 'windows' && os !== 'mac') throw new Error(`${platform}: 견줄 모양이 없다. 도구는 윈도우 크롬과 맥 크롬 모양만 보낸다.`);
  const sent = await sentOrders(os === 'windows');
  const out = [`기록: ${platform}   견준 것: 도구의 ${os === 'windows' ? '윈도우' : '맥'} 크롬 모양`, `  ${rec.userAgent}`];
  if (/Headless/.test(rec.userAgent)) out.push('  주의: 창 없는 크롬으로 만든 흉내 기록이다. 진짜 자판이 아니다.');
  if (browser !== 'chrome' && browser !== 'edge') out.push('  주의: 크롬 계열이 아닌 브라우저의 기록이다. 다른 것이 당연하다.');
  const differences = {};
  for (const id of STEPS) {
    const step = rec.steps.find((s) => s.id === id);
    const real = part(step?.events ?? [], CODES[id]);
    out.push('');
    if (step?.skipped) { differences[id] = null; out.push(`[${id}] 넘긴 단계라 견주지 않는다.${step.events.length ? ' 안 된 시도의 신호는 기록 파일에 있다.' : ''}`); continue; }
    if (!real.length) { differences[id] = null; out.push(`[${id}] 기록에 이 키가 없다`); continue; }
    const rows = align(real, part(sent[id], CODES[id]));
    differences[id] = rows.filter((r) => r.differs.length);
    out.push(`[${id}] ${differences[id].length ? `다른 곳 ${differences[id].length}` : '같음'}`);
    if (SENT[id].note) out.push(`  참고: ${SENT[id].note}`);
    const w = Math.max(...rows.map((r) => width(show(r.real)))) + 3;
    out.push(`    ${pad('기록', w)}도구가 보낸 것`);
    for (const r of rows) {
      const why = { extra: '도구에는 없음', missing: '기록에는 없음' }[r.differs[0]] ?? `다름: ${r.differs.join(', ')}`;
      out.push(`  ${r.differs.length ? '≠' : ' '} ${pad(show(r.real), w)}${show(r.sent)}${r.differs.length ? `   ← ${why}` : ''}`);
    }
  }
  const none = STEPS.filter((id) => !differences[id]);
  const off = STEPS.filter((id) => differences[id]?.length);
  out.push('');
  if (off.length) out.push(`다른 키: ${off.join(', ')}`);
  if (none.length) out.push(`견주지 못한 키: ${none.join(', ')}`);
  if (!off.length) out.push(none.length ? (none.length < STEPS.length ? '나머지는 같다.' : '견준 키가 없다.') : '여덟 키 모두 같다.');
  return { text: out.join('\n'), differences };
}

if (process.argv[1] && realpathSync(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  try {
    if (!process.argv[2]) throw new Error('쓰는 법: node tools/compare.mjs field/keys/<기록>.json');
    const { text, differences } = await compare(JSON.parse(readFileSync(process.argv[2], 'utf8')));
    console.log(text);
    process.exitCode = Object.values(differences).some((d) => !d || d.length) ? 1 : 0;
  } catch (e) { console.error(e.message); process.exitCode = 2; }
}
