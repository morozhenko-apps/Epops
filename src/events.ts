const bytes = new TextEncoder()
export const eventName = "teledot.message.received"
export const replyName = "teledot_reply"
export const fields = {
  type: "object", additionalProperties: false,
  required: ["request_id", "text"],
  properties: { request_id: { type: "string" }, text: { type: "string" } }
}
export const catalog = {
  name: eventName, description: "A private owner message is ready for a reply.",
  delivery: ["webhook"], payloadSchema: fields,
  inputSchema: { type: "object", properties: {}, additionalProperties: false }
}

export async function signingKey(secret: string) {
  if (typeof secret !== "string" || !/^whsec_[A-Za-z0-9+/]{32,86}={0,2}$/.test(secret))
    throw Error("invalid_secret")
  let raw: string
  try { raw = atob(secret.slice(6)) } catch { throw Error("invalid_secret") }
  if (raw.length < 24 || raw.length > 64) throw Error("invalid_secret")
  return crypto.subtle.importKey("raw", Uint8Array.from(raw, c => c.charCodeAt(0)),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"])
}

export async function signedDelivery(key: CryptoKey, subscription: string,
  id: string, value: object, now: number) {
  const body = JSON.stringify(value)
  if (bytes.encode(body).length > 262144) throw Error("oversize")
  const timestamp = String(Math.floor(now / 1000))
  const mac = await crypto.subtle.sign("HMAC", key, bytes.encode([id,timestamp,body].join(".")))
  return { body, headers: {
    "content-type": "application/json",
    "webhook-id": id, "webhook-timestamp": timestamp,
    "webhook-signature": "v1," + btoa(String.fromCharCode(...new Uint8Array(mac))),
    "x-mcp-subscription-id": subscription
  }}
}
