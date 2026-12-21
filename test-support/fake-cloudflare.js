// Fake Cloudflare API that follows the documented rules (incl. post-Oct-2026: no `connections` on tunnel GET,
// and "tunnel must have no active connections" to delete).
export function installFakeCloudflare() {
  const A = 'a'.repeat(32), Z = 'b'.repeat(32);
  const st = { tunnels: new Map(), dns: [], active: new Set(), log: [] };
  const ok = (result) => new Response(JSON.stringify({ success: true, errors: [], messages: [], result }), { status: 200 });
  const fail = (status, message) => new Response(JSON.stringify({ success: false, errors: [{ code: 1000, message }], result: null }), { status });
  const real = globalThis.fetch;
  globalThis.fetch = async (url, opts = {}) => {
    const u = new URL(String(url));
    if (u.hostname !== 'api.cloudflare.com') return real(url, opts);
    const p = u.pathname.replace('/client/v4', ''), m = (opts.method || 'GET').toUpperCase();
    st.log.push(`${m} ${p}${u.search}`);
    if (!String(opts.headers?.Authorization || '').startsWith('Bearer ')) return fail(401, 'no bearer token');
    let x;
    if (m === 'GET' && p === '/accounts') return ok([{ id: A, name: 'My Account' }]);
    if (m === 'GET' && p === '/zones') return ok([{ id: Z, name: 'example.com', account: { id: A } }]);
    if (m === 'GET' && p === `/zones/${Z}`) return ok({ id: Z, name: 'example.com' });
    if (m === 'POST' && p === `/accounts/${A}/cfd_tunnel`) {
      const body = JSON.parse(opts.body); if (body.config_src !== 'cloudflare') return fail(400, 'config_src must be cloudflare');
      const t = { id: crypto.randomUUID(), name: body.name, status: 'inactive' }; st.tunnels.set(t.id, t); return ok(t);
    }
    if ((x = p.match(new RegExp(`^/accounts/${A}/cfd_tunnel/([^/]+)(/.*)?$`)))) {
      const t = st.tunnels.get(x[1]); const sub = x[2] || '';
      if (!t) return fail(404, 'tunnel not found');
      if (m === 'GET' && sub === '/token') return ok('eyJhIjoiZmFrZSIsInQiOiJmYWtlIiwicyI6ImZha2UifQ==');
      if (m === 'PUT' && sub === '/configurations') { const c = JSON.parse(opts.body).config; if (!Array.isArray(c?.ingress) || c.ingress.at(-1).service !== 'http_status:404') return fail(400, 'bad ingress'); return ok({}); }
      if (m === 'GET' && sub === '') return ok({ id: t.id, name: t.name, status: st.active.has(t.id) ? 'healthy' : 'down' }); // no `connections`
      if (m === 'GET' && sub === '/connections') return ok(st.active.has(t.id) ? [{ id: 'connector-1', conns: [{ id: 'c1' }, { id: 'c2' }, { id: 'c3' }, { id: 'c4' }] }] : []);
      if (m === 'DELETE' && sub === '/connections') { st.active.delete(t.id); return ok(null); }
      if (m === 'DELETE' && sub === '') { if (st.active.has(t.id)) return fail(400, 'Cannot delete tunnel with active connections'); st.tunnels.delete(t.id); return ok(t); }
    }
    if (m === 'GET' && p === `/zones/${Z}/dns_records`) return ok(st.dns.filter((d) => d.name === u.searchParams.get('name')));
    if (m === 'POST' && p === `/zones/${Z}/dns_records`) { const r = { id: 'rec' + (st.dns.length + 1), ...JSON.parse(opts.body) }; st.dns.push(r); return ok(r); }
    if (m === 'DELETE' && p.startsWith(`/zones/${Z}/dns_records/`)) { st.dns = st.dns.filter((d) => d.id !== p.split('/').pop()); return ok({}); }
    return fail(404, `fake CF: unhandled ${m} ${p}`);
  };
  return { st, A, Z };
}
