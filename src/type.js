// 사람이 자판으로 치는 순서를 흉내 낸다.
//
// 조합 중에 누른 키가 들어오는 순서는 브라우저와 언어마다 다르다. 여기서 흉내 내는 것은 셋이다.
//   ja      일본어·중국어: Enter 는 "이 글자로 정함", 화살표는 "다른 후보", Escape 는 "변환 취소"일 뿐이다. 앱은 아무것도 하면 안 된다.
//           keydown(229, isComposing) → compositionend → keyup
//   ko      한국어: 조합을 끝내는 키 뒤에 진짜 키가 한 번 더 온다. 앱은 한 번만 움직여야 한다.
//           keydown(229, isComposing) → compositionend → keyup → keydown(13) → keyup
//
// 같은 순서라도 조합 중 keydown(229)의 key 는 운영체제마다 다르다. 그래서 두 모양으로 보낸다.
//   맥 크롬      key 가 진짜 키 이름 그대로다('Enter', 'Escape', ','). 글자가 되는 키(쉼표·띄어쓰기)는 마지막 글자와 한 덩어리로 들어온다(joined).
//               소스에서 확인: chromium content/app_shim_remote_cocoa/render_widget_host_view_cocoa.mm
//   윈도우 크롬  key 가 'Process' 다. 진짜 자판 기록(한국어 입력기, Escape): https://github.com/memrynote/memry/issues/5877
//               Enter·Tab 은 진짜 자판 기록으로 확인: 진짜 자판 기록(12-25). 쉼표·띄어쓰기는 같은 입력기가 같은 식으로 낸다고 보고 보낸다.
//   자모를 치는 keydown 은 두 모양 모두 'Process' 로 보낸다. 맥의 진짜 key 값은 확인한 출처가 없다.
//   safari  옛 사파리: compositionend 가 먼저 오고, 뒤따르는 keydown 은 isComposing 이 false 다. keyCode 229 만 남는다.
//           https://bugs.webkit.org/show_bug.cgi?id=165004 — 2026-04 에 WebKit 에서 고쳐짐. 그래서 오류가 아니라 주의로 알린다.
const L = [...'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ'];
const PROCESS = 229;

/** 한 글자를 치는 동안 화면에 보이는 모양들. '한' → ㅎ, 하, 한 */
export function steps(ch) {
  const n = ch.codePointAt(0) - 0xac00;
  if (n < 0 || n > 11171) return [ch];
  const tail = n % 28;
  const out = [L[Math.floor(n / 588)], String.fromCharCode(0xac00 + n - tail)];
  if (tail) out.push(ch);
  return out;
}

export const KEYS = {
  enter: { key: 'Enter', code: 'Enter', vk: 13, text: '\r' },
  tab: { key: 'Tab', code: 'Tab', vk: 9 },
  escape: { key: 'Escape', code: 'Escape', vk: 27 },
  up: { key: 'ArrowUp', code: 'ArrowUp', vk: 38 },
  down: { key: 'ArrowDown', code: 'ArrowDown', vk: 40 },
  backspace: { key: 'Backspace', code: 'Backspace', vk: 8 },
  space: { key: ' ', code: 'Space', vk: 32, text: ' ' },
  comma: { key: ',', code: 'Comma', vk: 188, text: ',' },
  shift: { key: 'Shift', code: 'ShiftLeft', vk: 16 },
  control: { key: 'Control', code: 'ControlLeft', vk: 17 },
};
const JAMO = { key: 'Process', code: '', vk: PROCESS };

const send = (page, type, k, vk = k.vk, text) => page.send('Input.dispatchKeyEvent', {
  type, key: k.key, code: k.code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, ...(text && { text }),
});
const compose = (page, text) => page.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
const commit = (page, text) => page.send('Input.insertText', { text });
/** 입력기가 가져간 키. 앱에는 keyCode 229 로 보이고, 브라우저는 아무것도 하지 않는다. win 이면 윈도우 크롬처럼 key 를 'Process' 로 보낸다. */
const taken = (page, k, win) => send(page, 'rawKeyDown', win ? { ...k, key: 'Process' } : k, PROCESS);

/** 조합과 상관없이 누르는 진짜 키. */
export async function press(page, k) {
  await send(page, k.text ? 'keyDown' : 'rawKeyDown', k, k.vk, k.text);
  await send(page, 'keyUp', k);
}

// 사람은 글쇠 사이에 틈이 있어서, 앱이 0초 뒤로 미뤄 둔 일은 다음 글쇠보다 먼저 끝난다. 그만큼만 틈을 준다.
// 조합할 때는 주지 않는다. 글쇠마다 신호가 여럿이라 이미 느리고, 더 느리면 마지막 글자와 Enter 사이의 시간이 들쭉날쭉해진다(확인함).
const breathe = (page) => page.send('Runtime.evaluate', { expression: 'window.__imeCheck?.breathe()', awaitPromise: true });

/** 영어처럼 글자마다 키 하나로 친다. 조합만 빠졌고 나머지는 같다. 견줄 기준. */
export async function plain(page, text) {
  for (const ch of text) {
    await press(page, { key: ch, code: '', vk: 0, text: ch });
    await breathe(page);
  }
}

/** 글은 같은데 입력 신호만 더 많다. 첫 글자를 한 번 쳤다가 지우고 다시 친다. */
export async function plainWithTypo(page, text) {
  await plain(page, [...text][0]);
  await press(page, KEYS.backspace);
  await plain(page, text);
}

/** 첫 자모만 쳤다가 바로 지운다. 조합한 것과 안 한 것. */
export async function eraseComposed(page, text) {
  await taken(page, JAMO);
  await compose(page, steps([...text][0])[0]);
  await send(page, 'keyUp', JAMO);
  await taken(page, KEYS.backspace);
  await compose(page, '');
  await send(page, 'keyUp', KEYS.backspace);
}
export async function erasePlain(page, text) {
  await plain(page, steps([...text][0])[0]);
  await press(page, KEYS.backspace);
}

/** 자모를 하나씩 조합해 친다. 마지막 글자는 조합 중인 채로 둔다. 마지막 글자를 돌려준다. */
export async function composeAll(page, text) {
  let last;
  for (const ch of text) {
    for (const [i, s] of steps(ch).entries()) {
      await taken(page, JAMO);
      if (i === 0 && last) await commit(page, last);
      await compose(page, s);
      await send(page, 'keyUp', JAMO);
    }
    last = ch;
  }
  return last;
}

export const endings = {
  /** 다른 키 없이 조합만 끝낸다. ja 와 safari 의 기준. */
  none: (page, last) => commit(page, last),
  async ja(page, last, k, win) {
    await taken(page, k, win);
    await commit(page, last);
    await send(page, 'keyUp', k);
  },
  /**
   * 변환 취소(Escape): 글자를 넣지 않고 빈 조합으로 끝난다. keydown → compositionupdate '' → compositionend '' (W3C UI Events 4.3.3).
   * k 없이 부르면 키 없이 조합만 취소한다. 견줄 기준.
   */
  async cancel(page, last, k, win) {
    if (k) await taken(page, k, win);
    await compose(page, '');
    if (k) await send(page, 'keyUp', k);
  },
  async safari(page, last, k) {
    await commit(page, last);
    await taken(page, k);
    await send(page, 'keyUp', k);
  },
  async ko(page, last, k, win) {
    // 윈도우 기록에는 두 keydown 사이에 keyup 이 없다. 맥 쪽은 보내던 그대로 둔다.
    if (!win) { await endings.ja(page, last, k); await press(page, k); return; }
    await taken(page, k, true);
    await commit(page, last);
    await send(page, k.text ? 'keyDown' : 'rawKeyDown', k, k.vk, k.text);
    // 손을 뗄 때도 'Process' 와 진짜 키가 차례로 온다(진짜 자판 기록(12-25) 의 Enter 와 글자 키).
    await send(page, 'keyUp', { ...k, key: 'Process' }, PROCESS);
    await send(page, 'keyUp', k);
  },
  /** 맥 크롬에서 글자가 되는 키(쉼표)는 마지막 글자와 한 덩어리로 들어오고, 진짜 키는 따로 오지 않는다. */
  async joined(page, last, k) {
    await taken(page, k);
    await commit(page, last + k.text);
    await send(page, 'keyUp', k);
  },
};
