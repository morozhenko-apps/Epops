export type OwnerMessage = { updateId: number, messageId: number, text: string }
type Result = { status: 400 | 403 | 405 | 413 | 503 | 204 } | { message: OwnerMessage }
export const MAX_BYTES = 1024 * 1024

// A message is a candidate for durable enqueue. Only the caller may acknowledge it.
export async function inspectTelegram(
  request: Request, owner: number, secret: string
): Promise<Result> {
  if (request.method !== "POST") return { status: 405 }
  if (!Number.isSafeInteger(owner) || owner <= 0 ||
      typeof secret !== "string" || !/^[a-zA-Z0-9_-]{32,256}$/.test(secret))
    return { status: 503 }
  if (request.headers.get("X-Telegram-Bot-Api-Secret-Token") !== secret)
    return { status: 403 }
  const reader = request.body?.getReader()
  if (!reader) return { status: 400 }
  try {
    let bytes = 0
    const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false })
    let raw = ""
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > MAX_BYTES) {
        await reader.cancel().catch(() => {})
        return { status: 413 }
      }
      raw += decoder.decode(value, { stream: true })
    }
    const update = JSON.parse(raw + decoder.decode())
    const m = update?.message
    if (!Number.isSafeInteger(update?.update_id) || update.update_id < 0)
      return { status: 400 }
    if (m?.chat?.type !== "private" || m.chat.id !== owner ||
        m.from?.id !== owner || m.from.is_bot !== false || m.sender_chat ||
        m.forward_origin || m.via_bot || m.business_connection_id || m.is_topic_message || m.message_thread_id!==undefined || m.ephemeral_message_id!==undefined || m.receiver_user!==undefined ||
        typeof m.text !== "string" || !m.text.trim()) return { status: 204 }
    if (!Number.isSafeInteger(m.message_id) || m.message_id <= 0)
      return { status: 400 }
    return { message: { updateId: update.update_id, messageId: m.message_id, text: m.text } }
  } catch {
    return { status: 400 }
  } finally {
    reader.releaseLock()
  }
}
