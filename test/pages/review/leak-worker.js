const way = location.search.slice(1);
const write = (v) => fetch(`/leak/${way}`, { method: 'POST', body: v });
const inner = way.endsWith('nested') && new Worker('leak-worker.js?inner');
const take = inner ? (v) => inner.postMessage(v) : write;
if (way.startsWith('shared')) onconnect = (e) => { e.ports[0].onmessage = (m) => take(m.data); };
else onmessage = (e) => take(e.data);
