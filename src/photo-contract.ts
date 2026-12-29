export const PHOTO_MAX_BYTES=1024*1024
export const PHOTO_MAX_SIDE=2048
export const PHOTO_TOOL="epops_read_photo"
export type OwnerPhoto={fileId:string,fileUniqueId:string,bytes:number,width:number,height:number}
const fileId=(v:unknown):v is string=>typeof v==="string"&&/^[A-Za-z0-9_-]{1,512}$/.test(v)
const integer=(v:unknown,min:number,max:number):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=min&&v<=max
export function validOwnerPhoto(v:unknown):v is OwnerPhoto{
  if(!v||typeof v!=="object"||Array.isArray(v))return false
  const p=v as Partial<OwnerPhoto>
  return Object.keys(p).length===5&&fileId(p.fileId)&&fileId(p.fileUniqueId)&&integer(p.bytes,1,PHOTO_MAX_BYTES)&&
    integer(p.width,1,PHOTO_MAX_SIDE)&&integer(p.height,1,PHOTO_MAX_SIDE)
}
export function selectPhoto(values:unknown):OwnerPhoto|null{
  if(!Array.isArray(values)||values.length<1||values.length>10)return null
  let best:OwnerPhoto|null=null
  for(const entry of values){
    if(!entry||typeof entry!=="object"||Array.isArray(entry))continue
    const photo={fileId:entry.file_id,fileUniqueId:entry.file_unique_id,bytes:entry.file_size,width:entry.width,height:entry.height}
    if(validOwnerPhoto(photo)&&(!best||photo.width*photo.height>best.width*best.height||
      (photo.width*photo.height===best.width*best.height&&photo.bytes>best.bytes)))best=photo
  }
  return best
}
export function photoText(caption:string,kind:"attached"|"unsupported"|"album"):string{
  const header=kind==="attached"?"Photo attached. Call epops_read_photo with this request_id before replying.":
    kind==="album"?"Photo album not supported yet; caption only.":"Photo unavailable (unsupported rendition); caption only."
  return header+(caption.trim()?"\nCaption:\n"+caption:"")
}
