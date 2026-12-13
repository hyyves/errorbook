// Netlify Functions 入口：把 Web Request 适配成 server.js 的 Node http handler
import { createRequire } from 'node:module';
import { Readable, Writable } from 'node:stream';

const require = createRequire(import.meta.url);
const handler = require('../../server.js');

export default async (request) => {
  const url = new URL(request.url);

  let bodyBuf = Buffer.alloc(0);
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    try {
      bodyBuf = Buffer.from(await request.arrayBuffer());
    } catch {
      bodyBuf = Buffer.alloc(0);
    }
  }

  const req = new Readable({ read() {} });
  if (bodyBuf.length) req.push(bodyBuf);
  req.push(null);
  req.url = url.pathname + url.search;
  req.method = request.method;
  req.headers = Object.fromEntries(request.headers.entries());
  req.httpVersion = '1.1';
  req.httpVersionMajor = 1;
  req.httpVersionMinor = 1;
  req.socket = { remoteAddress: request.headers.get('x-nf-client-connection-ip') || '0.0.0.0' };

  const chunks = [];
  const outHeaders = {};
  let status = 200;

  const res = new Writable({
    write(chunk, _enc, cb) {
      chunks.push(Buffer.from(chunk));
      cb();
    },
  });

  res.statusCode = status;
  res.writeHead = (code, hdrs) => {
    res.statusCode = code;
    if (hdrs && typeof hdrs === 'object') {
      for (const [k, v] of Object.entries(hdrs)) {
        if (v !== undefined && v !== null) outHeaders[k.toLowerCase()] = v;
      }
    }
    return res;
  };
  res.setHeader = (k, v) => { outHeaders[String(k).toLowerCase()] = v; return res; };
  res.getHeader = (k) => outHeaders[String(k).toLowerCase()];
  res.removeHeader = (k) => { delete outHeaders[String(k).toLowerCase()]; };
  res.flushHeaders = () => {};

  const done = new Promise((resolve) => {
    res.on('finish', resolve);
    res.on('close', resolve);
  });

  const guarded = Promise.race([
    Promise.resolve(handler(req, res)).catch((e) => {
      status = 500;
      outHeaders['content-type'] = 'application/json; charset=utf-8';
      chunks.push(Buffer.from(JSON.stringify({ error: e.message })));
    }),
    new Promise((resolve) => setTimeout(resolve, 9000)),
  ]);
  await guarded;
  await Promise.race([done, new Promise((resolve) => setTimeout(resolve, 2000))]);

  const headers = new Headers();
  for (const [k, v] of Object.entries(outHeaders)) {
    if (v === undefined || v === null) continue;
    if (Array.isArray(v)) v.forEach((item) => headers.append(k, String(item)));
    else headers.set(k, String(v));
  }

  const body = request.method === 'HEAD' ? null : Buffer.concat(chunks);
  return new Response(body, { status: res.statusCode || 200, headers });
};