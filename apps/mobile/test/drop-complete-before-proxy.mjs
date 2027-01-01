import http from 'node:http';

const server = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = Buffer.concat(chunks);
  if (req.method === 'POST' && req.url?.includes('/complete')) {
    console.log(`dropped complete before upstream ${req.url} bytes=${body.length}`);
    req.socket.destroy();
    return;
  }
  const headers = { ...req.headers, host: 'localhost:4000' };
  delete headers['content-length'];
  const upstream = await fetch(`http://localhost:4000${req.url}`, {
    method: req.method,
    headers,
    body: ['GET', 'HEAD'].includes(req.method ?? 'GET') ? undefined : body
  });
  const buf = Buffer.from(await upstream.arrayBuffer());
  res.writeHead(upstream.status, Object.fromEntries(upstream.headers.entries()));
  res.end(buf);
});

server.listen(4010, '127.0.0.1', () => {
  console.log('drop-before-complete proxy listening on 4010');
});
