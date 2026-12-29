/** Single explicit real-service switch. Legacy deployments are interpreted
 * exactly as before until the owner migrates configuration atomically. */
const legacy={
  message:"REAL_MESSAGE_ENABLED",
  transport:"REAL_TRANSPORT_ENABLED",
  photo:"REAL_PHOTO_ENABLED",
  notification:"REAL_NOTIFY_ENABLED",
  reaction:"REAL_REACTION_ENABLED",
  album:"REAL_ALBUM_ENABLED"
} as const
type RealFeature=keyof typeof legacy
type LegacyKey=typeof legacy[RealFeature]
export type RealFeatureSettings=Partial<Record<LegacyKey|"REAL_ENABLED",string>>

export function realFeatureEnabled(env:RealFeatureSettings,feature:RealFeature):boolean{
  if(env.REAL_ENABLED===undefined)return env[legacy[feature]]==="true"
  // False, malformed and ambiguous mixed settings all fail closed.
  return env.REAL_ENABLED==="true"&&Object.values(legacy).every(key=>env[key]===undefined)
}
