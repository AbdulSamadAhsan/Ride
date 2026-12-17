export const pakistanFormat = (options) =>
  new Intl.DateTimeFormat('en-PK',{...options,timeZone:'Asia/Karachi'})

export const clock = pakistanFormat({hour:'numeric',minute:'2-digit'})
export const liveClock = pakistanFormat({hour:'numeric',minute:'2-digit',second:'2-digit'})
const dateTime = pakistanFormat({dateStyle:'medium',timeStyle:'short'})
const pickupTime = pakistanFormat({month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})

export const dateStamp = (time) => dateTime.format(time) + ' PKT'
export const pickupStamp = (time) => pickupTime.format(time) + ' PKT'
