export function problem(statusCode, message) { return Object.assign(new Error(message), { statusCode }); }

export function respond(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

export async function readPayload(req, limit = 48000) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) throw problem(415, '請使用 JSON 交辦任務。');
  if (Number(req.headers['content-length']) > limit) throw problem(413, '訊息或附件過大。');
  const parts = [];
  let size = 0;
  for await (const part of req) {
    size += part.length;
    if (size > limit) throw problem(413, '訊息或附件過大。');
    parts.push(part);
  }
  try {
    const data = JSON.parse(Buffer.concat(parts).toString('utf8'));
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error();
    return data;
  } catch { throw problem(400, '訊息格式錯誤。'); }
}
