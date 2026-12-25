// 시험용 화면을 이 컴퓨터 안에서만 열어 주는 작은 서버. iframe 은 file: 로는 안을 볼 수 없어서 필요하다.
//   /redir/이름.html   다른 주소(other)에 있는 같은 화면으로 넘긴다
//   /hang              끝내 답하지 않는다
//   /turn              몇 번째로 물었는지 답한다
//   /msg/이름 /msgs/이름 /sse/이름   보낸 글을 쌓아 두고, 모두 돌려주고, 새 글을 모든 창에 알린다
//   /draft/이름        쓰던 글을 하나만 기억한다. 모든 창이 같이 쓴다
//   /suggest?q=        검색 추천
//   /jumble?q=         들쭉날쭉한 때에 오는 검색 추천. 번호와 순서가 물을 때마다 다르다
//   /late?ms=          그만큼 있다가 답한다
//   /longpoll          25초 뒤에야 답한다
//   /form/이름         보낸 폼의 제목을 다음 화면에 적어 준다
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';

/** @param {string} [remote] 이 컴퓨터를 가리키지만 "내 컴퓨터가 아닌 곳"으로 여겨지는 주소. 예: 127.0.0.2 */
export async function serve(remote) {
  const writes = [];
  let turns = 0;
  let jumbles = 0;
  const [msgs, drafts, subs] = [{}, {}, {}];
  const body = async (req) => { let s = ''; for await (const d of req) s += d; return s; };
  const json = (res, o) => { res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' }).end(JSON.stringify(o)); };
  /** 기억하는 서버 흉내. 맡아서 답했으면 true. */
  const app = async (req, res) => {
    const u = new URL(req.url, 'http://x');
    const [, what, name] = u.pathname.split('/');
    if (req.method !== 'GET') {
      if (!name || !['msg', 'draft', 'form'].includes(what)) return false;
      const sent = await body(req);
      if (what === 'form') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(`<p>저장됨: ${new URLSearchParams(sent).get('title')}</p>`); return true; }
      const { t } = JSON.parse(sent);
      if (what === 'draft') drafts[name] = t;
      else { (msgs[name] ??= []).push(t); for (const s of subs[name] ?? []) s.write(`data: ${JSON.stringify(t)}\n\n`); }
      json(res, {});
    } else if (what === 'msgs') json(res, msgs[name] ?? []);
    else if (what === 'draft') json(res, { t: drafts[name] ?? '' });
    else if (what === 'suggest') { const q = u.searchParams.get('q'); setTimeout(() => json(res, q ? [`${q} 추천`, `${q} 뜻`, `${q} 노래`] : []), 60); }
    else if (what === 'jumble') {
      const q = u.searchParams.get('q');
      const from = jumbles += 4;
      const words = ['', ' 추천', ' 뜻', ' 노래'].map((w, i) => ({ id: from + i, text: `${q}${w}` }));
      setTimeout(() => json(res, q ? [...words.slice(from / 4 % 4), ...words.slice(0, from / 4 % 4)] : []), 40 + Math.random() * 120);
    }
    else if (what === 'late') setTimeout(() => json(res, {}), Number(u.searchParams.get('ms')));
    else if (what === 'longpoll') setTimeout(() => json(res, {}), 25000).unref();
    else if (what === 'sse') {
      res.writeHead(200, { 'content-type': 'text/event-stream' }).write(':\n\n');
      (subs[name] ??= new Set()).add(res);
      req.on('close', () => subs[name].delete(res));
    } else return false;
    return true;
  };
  const base = (s) => `http://${s.address().address}:${s.address().port}/`;
  const answer = async (req, res) => {
    if (req.method !== 'GET') writes.push(`${req.method} ${req.url}`);
    if (await app(req, res)) return;
    if (req.method !== 'GET') { req.resume(); res.writeHead(204).end(); return; }
    const path = new URL(req.url, 'http://x').pathname;
    if (path === '/hang') return;
    if (path === '/turn') { res.end(String(++turns)); return; }
    if (path.startsWith('/redir/')) { res.writeHead(302, { location: `${base(other)}${path.slice(7)}` }).end(); return; }
    const [, name, kind] = /^\/([\w-]+(?:\/[\w-]+)*\.(html|js))$/.exec(path) ?? [];
    try {
      const body = await readFile(new URL(`./pages/${name}`, import.meta.url));
      res.writeHead(200, { 'content-type': `text/${kind === 'js' ? 'javascript' : 'html'}; charset=utf-8` }).end(body);
    } catch { res.writeHead(404).end(); }
  };
  const [server, other] = await Promise.all(['127.0.0.1', remote ?? '127.0.0.1'].map((host) => new Promise((ok, no) => {
    const s = createServer(answer);
    s.once('error', no).listen(0, host, () => ok(s));
  })));
  return {
    writes,
    url: (path) => base(server) + path,
    other: (path) => base(other) + path,
    close: () => Promise.all([server, other].map((s) => { s.closeAllConnections(); return new Promise((r) => s.close(r)); })),
  };
}
