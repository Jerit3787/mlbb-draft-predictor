/** Small helpers shared by the server's request handlers. */

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export async function readBody(req, maxBytes = 1024) {
  // Refused before reading: stopping halfway cuts the connection, and the browser may never see the answer.
  if (Number(req.headers["content-length"]) > maxBytes) throw new HttpError(413, "Request too large.");
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw new HttpError(413, "Request too large.");
    chunks.push(chunk);
  }
  let body = {};
  try {
    if (size > 0) body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "Not valid JSON.");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new HttpError(400, "Not a valid request.");
  return body;
}
