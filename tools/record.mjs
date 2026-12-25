// 진짜 자판이 내는 키 순서를 받아 적는 작은 서버. 이 컴퓨터 안에서만 열린다.
//   node tools/record.mjs   → 나온 주소를 크롬에서 연다. 여덟 번 치면 field/keys/ 에 저장하고 스스로 꺼진다.
import { createServer } from 'node:http';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const LIMIT = 1024 * 1024;
export const STEPS = ['enter', 'tab', 'escape', 'comma', 'space', 'backspace', 'down', 'left'];
const TYPES = new Set(['keydown', 'keyup', 'beforeinput', 'input', 'compositionstart', 'compositionupdate', 'compositionend', 'blur']);

/** 'windows-chrome' 처럼 적는다. 파일 이름에 쓰므로 정해 둔 낱말만 나온다. */
export function platformOf(ua) {
  const pick = (list) => list.find(([, re]) => re.test(ua))?.[0] ?? 'other';
  return `${pick([['windows', /Windows NT/], ['mac', /Macintosh/], ['linux', /Linux/]])}-${pick([['edge', /Edg\//], ['firefox', /Firefox\//], ['chrome', /Chrome\//], ['safari', /Safari\//]])}`;
}

const refuse = (status, why) => { throw Object.assign(new Error(why), { status }); };

/** 정해 둔 것만 남긴다. 모르는 칸은 저장하지 않는다. */
function clean(text) {
  let o;
  try { o = JSON.parse(text); } catch { refuse(400, 'not JSON'); }
  const str = (v) => (typeof v === 'string' && v.length <= 1000 ? v : refuse(400, 'not a recording'));
  if (!Array.isArray(o?.steps) || o.steps.map((s) => s?.id).join() !== STEPS.join()) refuse(400, 'not a recording');
  const event = (e) => {
    if (!TYPES.has(e?.type) || typeof e.t !== 'number') refuse(400, 'not a recording');
    const out = { t: e.t, type: e.type };
    for (const k of ['key', 'code', 'inputType']) if (e[k] !== undefined) out[k] = str(e[k]);
    if (e.keyCode !== undefined) out.keyCode = Number(e.keyCode);
    if (e.isComposing !== undefined) out.isComposing = !!e.isComposing;
    if (e.data !== undefined) out.data = e.data === null ? null : str(e.data);
    out.value = str(e.value);
    return out;
  };
  return {
    userAgent: str(o.userAgent),
    platform: str(o.platform),
    // 넘긴 단계는 마지막으로 안 된 시도만 있거나 비어 있다.
    steps: o.steps.map((s) => (Array.isArray(s.events) && (s.events.length || s.skipped === true) ? { id: s.id, ...(s.skipped === true && { skipped: true }), events: s.events.map(event) } : refuse(400, 'not a recording'))),
  };
}

/** 이미 있는 파일은 절대 덮어쓰지 않는다. 같은 분에 또 저장하면 이름 뒤에 -2, -3 을 붙인다. */
function save(dir, rec, now) {
  mkdirSync(dir, { recursive: true });
  const two = (n) => String(n).padStart(2, '0');
  const name = `${platformOf(rec.userAgent)}-${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}`;
  // 이벤트 하나를 한 줄에 적는다. 사람이 읽고 견주기 쉽다.
  const steps = rec.steps.map((s) => `    { "id": ${JSON.stringify(s.id)},${s.skipped ? ' "skipped": true,' : ''} "events": [\n${s.events.map((e) => `      ${JSON.stringify(e)}`).join(',\n')}\n    ] }`);
  const text = `{\n  "userAgent": ${JSON.stringify(rec.userAgent)},\n  "platform": ${JSON.stringify(rec.platform)},\n  "steps": [\n${steps.join(',\n')}\n  ]\n}\n`;
  for (let n = 1; ; n++) {
    const file = join(dir, `${name}${n > 1 ? `-${n}` : ''}.json`);
    try { writeFileSync(file, text, { flag: 'wx' }); return file; } catch (e) { if (e.code !== 'EEXIST') throw e; }
  }
}

async function read(req) {
  if (Number(req.headers['content-length']) > LIMIT) refuse(413, 'too large');
  const parts = [];
  let size = 0;
  for await (const d of req) {
    size += d.length;
    if (size > LIMIT) refuse(413, 'too large');
    parts.push(d);
  }
  return Buffer.concat(parts).toString('utf8');
}

/** @param {{dir?:string, now?:()=>Date, saved?:(file:string)=>void}} [options] */
export async function start({ dir = fileURLToPath(new URL('../field/keys/', import.meta.url)), now = () => new Date(), saved } = {}) {
  let origin;
  const server = createServer(async (req, res) => {
    const reply = (status, type, body) => res.writeHead(status, {
      'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store', connection: 'close',
      'content-security-policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'",
    }).end(body);
    try {
      // 이름만 바꿔 이 컴퓨터를 가리키게 한 남의 주소도 막는다.
      if (`http://${req.headers.host}` !== origin) refuse(403, 'wrong host');
      const { pathname } = new URL(req.url, origin);
      if (req.method === 'GET' && pathname === '/') { reply(200, 'text/html', readFileSync(new URL('./record.html', import.meta.url))); return; }
      if (req.method !== 'POST' || pathname !== '/save') refuse(404, 'not found');
      if (req.headers.origin !== origin) refuse(403, 'wrong origin');
      if (req.headers['content-type'] !== 'application/json') refuse(415, 'not JSON');
      const file = save(dir, clean(await read(req)), now());
      res.once('close', () => saved?.(file));
      reply(200, 'application/json', JSON.stringify({ file: basename(file) }));
    } catch (e) {
      if (!res.headersSent) reply(e.status ?? 500, 'text/plain', e.status ? e.message : 'could not save');
      if (!e.status) console.error(e.message);
    }
  });
  await new Promise((ok, no) => { server.once('error', no).listen(0, '127.0.0.1', ok); });
  origin = `http://127.0.0.1:${server.address().port}`;
  return { url: `${origin}/`, close: () => { server.closeAllConnections(); return new Promise((r) => { server.close(r); }); } };
}

if (process.argv[1] && realpathSync(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  const s = await start({ saved: (file) => { console.log(`\n저장했어요: ${file}\n끝났습니다. 이 창은 닫아도 됩니다.`); s.close(); } });
  console.log(`크롬에서 이 주소를 여세요:\n\n  ${s.url}\n\n끝나면 저장하고 스스로 꺼집니다. 그만두려면 Ctrl+C.`);
}
