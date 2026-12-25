// 페이지 안에서 도는 코드. 문자열로 바꿔 넣으므로 바깥 변수를 쓰지 않는다.
// 같은 주소의 iframe 에도 하나씩 들어가고, 맨 위 창의 것이 모두 모아 본다.
export function inPage() {
  if (window.__imeCheck) return;
  const TEXT_TYPES = new Set(['text', 'search', 'tel', '']);
  // 글을 치는 칸이지만 검사하지 않는 종류. 빼놓았다고 알린다.
  const OTHER_TYPES = new Set(['email', 'url', 'password', 'number', 'date', 'time', 'datetime-local', 'month', 'week']);
  const MARK = /active|select|highlight|current|focus|open|checked|expanded|pressed/i;
  const LATE = 1500;
  const seen = { submits: 0, interrupted: 0 };
  let composing = false;

  // 화면이 "조금 뒤에" 하려고 걸어 둔 일. 이것이 남아 있으면 아직 다 움직인 것이 아니다.
  // 시계처럼 되풀이되는 것과 LATE 보다 늦은 것은 기다리지 않는다. 되풀이되는 것이 있으면 loose 로 알리기만 한다.
  const timers = new Map();
  const later = window.setTimeout.bind(window);
  const ticking = new Set();
  let loose = false;
  let running;
  const wrap = (name, f) => { if (window[name]) window[name] = new Proxy(window[name], { apply: (real, self, args) => f((...a) => Reflect.apply(real, self === undefined ? window : self, a), args) }); };
  wrap('setTimeout', (real, [fn, delay, ...rest]) => {
    if (typeof fn !== 'function') return real(fn, delay, ...rest);
    const source = String(fn);
    // 같은 일을 같은 간격으로, 또는 세 번 잇달아 다시 걸면 되풀이로 본다. lodash 의 debounce 는 한두 번, 남은 시간만큼만 다시 건다.
    const again = running?.source === source ? running.again + 1 : 0;
    if (again && (running.delay === delay || again > 2)) { ticking.add(source); loose = true; }
    const me = { source, delay, again };
    const id = real(function (...a) {
      timers.delete(id);
      const before = running;
      running = me;
      try { return fn.apply(this, a); } finally { running = before; }
    }, delay, ...rest);
    if (!(delay > LATE) && !ticking.has(source)) timers.set(id, me);
    return id;
  });
  for (const name of ['clearTimeout', 'clearInterval']) wrap(name, (real, [id]) => { timers.delete(id); return real(id); });
  wrap('setInterval', (real, args) => { loose = true; return real(...args); });
  let frame = 0;
  wrap('requestAnimationFrame', (real, [fn]) => {
    // 화면을 그릴 때마다 도는 것도 되풀이다.
    if (frame > 5) loose = true;
    const depth = frame + 1;
    return real((t) => { const before = frame; frame = depth; try { return fn(t); } finally { frame = before; } });
  });
  // 끝이 있는 움직임(사라지는 창)이 남아 있는지. 끝없이 도는 것은 뺀다.
  const moving = () => document.getAnimations().some((a) => {
    const end = a.effect?.getComputedTiming().endTime;
    return a.playState === 'running' && end <= LATE;
  });

  const inner = (el) => { try { return el.localName === 'iframe' ? el.contentDocument : null; } catch { return null; } };
  const all = (root, out = []) => {
    for (const el of root.querySelectorAll('*')) {
      out.push(el);
      if (el.shadowRoot) all(el.shadowRoot, out);
      const doc = inner(el);
      if (doc && shown(el)) all(doc, out);
    }
    return out;
  };
  const shown = (el) => {
    const r = el.getBoundingClientRect(), s = getComputedStyle(el);
    return r.width > 1 && r.height > 1 && s.visibility !== 'hidden' && s.display !== 'none';
  };
  // 꾸민 칸 뒤에 숨겨 둔 원래 칸은 사람이 칠 수 없다.
  const visible = (el) => !el.closest('[aria-hidden="true"], [inert]') && el.getAttribute('tabindex') !== '-1' && shown(el);
  const editable = (el) => {
    if (el.disabled || el.readOnly || el.localName === 'style') return false;
    if (el.localName === 'textarea') return true;
    if (el.localName === 'input') return TEXT_TYPES.has((el.getAttribute('type') || '').toLowerCase());
    return el.isContentEditable && !el.parentElement?.isContentEditable;
  };
  const tidy = (s) => s.replace(/\u200b|\ufeff/g, '').replace(/\u00a0/g, ' ');
  const read = (el) => tidy(('value' in el ? el.value : el.innerText) ?? '');
  const label = (el, more = '') => {
    const id = el.id && `#${el.id}`;
    const hint = el.getAttribute('aria-label') || el.placeholder || el.getAttribute('data-placeholder') || el.getAttribute('name') || more;
    return `<${el.localName}${id || ''}>${hint ? ` "${hint.trim().slice(0, 40)}"` : ''}${el.ownerDocument === document ? '' : ' in iframe'}`;
  };
  const deepActive = () => {
    let a = document.activeElement;
    for (let next; (next = a?.shadowRoot?.activeElement ?? (a && inner(a)?.activeElement));) a = next;
    return a;
  };
  /** 단추와 체크 상자처럼 글 칸이 아닌 것까지 부르는 이름. */
  const name = (el) => label(el, el.localName === 'button' ? el.textContent : el.labels?.[0]?.textContent);
  // 커서가 있는 곳. 이름이 같은 것이 여럿이면 몇째인지도 적는다.
  const focused = (els) => {
    const a = deepActive();
    if (!a || a.localName === 'body') return 'nothing';
    // 안내 글이 열 때마다 다른 칸도 있으므로 치던 칸은 이름으로 부르지 않는다.
    if (a === target || target?.contains(a)) return 'this field';
    const n = els.filter((el) => el.localName === a.localName && name(el) === name(a)).indexOf(a);
    return n > 0 ? `${name(a)} (${n + 1})` : name(a);
  };
  // 화면 글. body.innerText 는 섀도 돔과 iframe 안을 빼놓으므로 따로 더한다.
  const text = (els) => {
    const parts = [document.body?.innerText || ''];
    for (const el of els) {
      if (el.shadowRoot) for (const c of el.shadowRoot.children) if (c.getClientRects().length) parts.push(c.innerText || '');
      const doc = inner(el);
      if (doc && shown(el)) parts.push(doc.body?.innerText || '');
    }
    return tidy(parts.join(' ')).replace(/\s+/g, ' ').trim();
  };
  // 같은 화면 글을 요소마다 나눈 것: [자리, 글]. 시계처럼 저절로 바뀌는 곳만 빼고 견줄 때 쓴다.
  // 자리는 같은 이름의 형제 중 몇째인지로 적는다. id 가 있으면 형제가 늘어도 밀리지 않는다.
  const step = (el) => {
    if (el.id) return `${el.localName}#${el.id}`;
    let n = 1;
    for (let p = el.previousElementSibling; p; p = p.previousElementSibling) if (p.localName === el.localName && !p.id) n++;
    return `${el.localName}[${n}]`;
  };
  const places = () => {
    const paths = new Map();
    return function path(el) {
      if (!el) return '';
      if (!paths.has(el)) paths.set(el, `${path(el.parentElement ?? el.getRootNode().host ?? el.ownerDocument.defaultView?.frameElement)}>${step(el)}`);
      return paths.get(el);
    };
  };
  const parts = (els, at) => els.flatMap((el) => {
    if (el.localName === 'textarea' || el.localName === 'style' || el.localName === 'script') return [];
    const own = tidy([...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.data).join(' ')).replace(/\s+/g, ' ').trim();
    return own && el.checkVisibility({ visibilityProperty: true }) ? [[at(el), own]] : [];
  });
  // 골라진 줄, 열린 상자처럼 글이 아니라 표시로만 보이는 것.
  const marks = (els, at) => els.flatMap((el) => {
    const on = [...el.classList].filter((c) => MARK.test(c));
    for (const { name, value } of el.attributes) if (/^(aria|data)-/.test(name) && MARK.test(name) && value !== 'false') on.push(`${name}=${value}`);
    return on.length ? [[at(el), `${el.localName} "${(el.textContent || '').trim().slice(0, 20)}" ${on.join(' ')}`]] : [];
  });
  // 단추가 켜졌는지, 체크했는지, 무엇을 골랐는지. 화면 글에는 나오지 않는다.
  const controls = (els, at) => els.flatMap((el) => {
    if (!/^(input|textarea|select|button)$/.test(el.localName) && !el.hasAttribute('aria-disabled')) return [];
    const is = [el.matches(':disabled') || el.getAttribute('aria-disabled') === 'true' ? 'disabled' : 'enabled'];
    if (el.readOnly) is.push('read-only');
    if (el.type === 'checkbox' || el.type === 'radio') is.push(el.indeterminate ? 'half checked' : el.checked ? 'checked' : 'not checked');
    if (el.localName === 'select') is.push(`set to "${[...el.selectedOptions].map((o) => o.text.trim()).join(', ')}"`);
    return [[at(el), is.join(', '), at === nowhere ? '' : name(el)]];
  });
  const nowhere = () => '';

  addEventListener('submit', () => { seen.submits++; }, true);
  // 앱이 조합 도중에 값을 바꾸면 크롬은 끝(end) 없이 시작(start)을 다시 보낸다.
  // 실제 자판에서는 이때 글자가 'ㅎㅏㄴ' 처럼 풀린다.
  addEventListener('compositionstart', () => { if (composing) seen.interrupted++; composing = true; }, true);
  addEventListener('compositionend', () => { composing = false; }, true);

  // 크롬은 type="search" 칸에서 조합 중인 Escape 에도 칸을 스스로 비운다. 앱의 버그가 아니므로 막는다.
  // 앱이 바깥으로 넘기지 않는 키도 있으므로 맨 먼저 막되, 앱에게는 막지 않은 것처럼 보이게 한다.
  addEventListener('keydown', (e) => {
    if (e.keyCode !== 229 || e.key !== 'Escape') return;
    e.preventDefault();
    let stopped = false;
    Object.defineProperties(e, {
      defaultPrevented: { get: () => stopped },
      returnValue: { get: () => !stopped, set: (v) => { if (v === false) stopped = true; } },
      preventDefault: { value: () => { stopped = true; } },
    });
  }, true);

  let target = null;
  const fields = (selector, els = all(document)) => els.filter((el) => editable(el) && visible(el) && (!selector || el.matches(selector)));
  const otherFields = (selector) => all(document).filter((el) => el.localName === 'input' && OTHER_TYPES.has(el.type) && !el.disabled && !el.readOnly && visible(el) && (!selector || el.matches(selector)));
  const alive = () => target?.isConnected && target.ownerDocument.defaultView;
  const busyHere = () => ({ waiting: timers.size > 0 || moving(), loose });
  window.__imeCheck = {
    seen,
    busy: busyHere,
    breathe: () => new Promise((r) => { later(r, 0); }),
    list: (selector) => fields(selector).map((el) => label(el)),
    unchecked: (selector) => otherFields(selector).map((el) => ({ field: label(el), type: el.type })),
    // 늦게 그려진 칸이 끼어들면 순서가 밀린다. 순서보다 이름표를 먼저 믿는다.
    focus(selector, index, name, nth) {
      const found = fields(selector);
      target = found.filter((el) => label(el) === name)[nth] ?? found[index];
      if (!target) return false;
      target.scrollIntoView({ block: 'center' });
      target.focus();
      const a = deepActive();
      return a === target || target.contains(a);
    },
    /** 커서를 둔 칸이 그사이 새 칸으로 바뀌었으면 새 칸을 잡는다. 화면이 커서를 옮겨 두었으면 그 칸, 아니면 같은 차례의 칸이다. */
    refocus(selector, index) {
      if (alive()) return true;
      const a = deepActive();
      const found = fields(selector);
      target = found.includes(a) ? a : found[index];
      target?.focus();
      return !!target;
    },
    click(selector) {
      const el = all(document).find((e) => e.matches(selector));
      el?.click();
      return !!el;
    },
    // 검사가 끝난 뒤의 모습. 두 검사의 이것이 같으면 앱이 똑같이 움직인 것이다.
    state(full) {
      const els = all(document);
      const frames = els.map((el) => inner(el)?.defaultView?.__imeCheck).filter(Boolean);
      const sum = (k) => frames.reduce((n, f) => n + f.seen[k], seen[k]);
      const busy = [busyHere(), ...frames.map((f) => f.busy())];
      const at = full ? places() : nowhere;
      return {
        value: alive() ? read(target) : '(field is gone)',
        shown: !alive() || shown(target),
        page: text(els),
        focus: focused(els),
        others: els.filter((el) => el !== target && (el.localName === 'input' || el.localName === 'textarea') && el.type !== 'password').map((el) => [at(el), read(el)]),
        controls: controls(els, at),
        marks: marks(els, at),
        submits: sum('submits'),
        interrupted: sum('interrupted'),
        url: location.pathname + location.search + location.hash,
        // 아직 할 일이 남았는지(waiting), 언제 움직일지 모르는 것이 있는지(loose). 견주는 데는 쓰지 않는다.
        waiting: busy.some((b) => b.waiting),
        loose: busy.some((b) => b.loose),
        ...(full && { parts: parts(els, at) }),
      };
    },
  };
}
