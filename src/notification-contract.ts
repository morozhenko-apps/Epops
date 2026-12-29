export const NOTIFY_TOOL="epops_notify"
export const notificationId=(id:unknown):id is string=>typeof id==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)
export const notifyFields={type:"object",properties:{notification_id:{type:"string",description:"A new random UUID v4 for each intended message; reuse the same UUID only to check its outcome."},text:{type:"string"}},required:["notification_id","text"],additionalProperties:false}
