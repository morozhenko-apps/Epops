export const REQUEST_LIMIT = 256 * 1024
export const CHALLENGE_LIMIT = 4096

export class BodyLimitError extends Error {}

// Read actual bytes, including requests whose Content-Length is absent or false.
export async function boundedBody(message: Request | Response, limit: number): Promise<ArrayBuffer> {
  const reader = message.body?.getReader()
  if (!reader) return new ArrayBuffer(0)
  const chunks: Uint8Array[] = []
  let length = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      length += value.byteLength
      if (length > limit) {
        await reader.cancel().catch(() => {})
        throw new BodyLimitError("body_limit")
      }
      chunks.push(value)
    }
  } finally { reader.releaseLock() }
  const bytes = new Uint8Array(length)
  let offset = 0
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
  return bytes.buffer
}

export async function boundedRequest(request: Request): Promise<Request> {
  if (!request.body) return request
  const body = await boundedBody(request, REQUEST_LIMIT)
  const headers = new Headers(request.headers)
  headers.delete("Content-Length")
  return new Request(request, { headers, body })
}
