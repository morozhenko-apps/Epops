// RFC 9207 stable ChatGPT callback. The OAuth provider, not the browser,
// supplies the validated request issuer and response Location.
export const CHATGPT_REDIRECT = "https://chatgpt.com/connector_platform_oauth_redirect"

type Authorization = {
  redirectUri?: string
  issuer?: string
  resource?: string
  codeChallenge?: string
  codeChallengeMethod?: string
}

export function exactAuthorization(request: Authorization, issuer: string): boolean {
  return request.redirectUri===CHATGPT_REDIRECT && request.issuer===issuer && request.resource===issuer+"/api" &&
    Boolean(request.codeChallenge) && request.codeChallengeMethod==="S256"
}

/** Assert the library-issued response is for the pinned client and current
 * issuer. Never repair, construct or return a redirect from raw client input. */
export function exactAuthorizationLocation(location: string | null | undefined, issuer: string,
  state: string | undefined, kind: "code" | "error"): boolean {
  if (!location) return false
  try {
    const url=new URL(location)
    if (url.origin+url.pathname!==CHATGPT_REDIRECT || url.username || url.password || url.hash) return false
    const query=url.searchParams
    if (query.getAll("iss").length!==1 || query.get("iss")!==issuer) return false
    const states=query.getAll("state")
    if (state ? states.length!==1 || states[0]!==state : states.length!==0) return false
    const opposite=kind==="code"?"error":"code"
    return query.getAll(kind).length===1 && Boolean(query.get(kind)) && !query.has(opposite)
  } catch { return false }
}
