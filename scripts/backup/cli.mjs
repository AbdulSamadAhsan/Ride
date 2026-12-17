import {createBundle,restoreLocal,verifyBundle} from './bundle.mjs'
import {isAbsolute} from 'node:path'

const [action,source,target,...extra]=process.argv.slice(2)
const {ROAM_BACKUP_DIR:directory,ROAM_BACKUP_KEY_FILE:key}=process.env
process.umask(0o077)
try {
  let result
  if (action==='capture' && !source && directory && key && process.env.BLOB_READ_WRITE_TOKEN) {
    result=await createBundle(directory,key)
  } else if (action==='verify' && source && isAbsolute(source) && !target && key) {
    result=await verifyBundle(source,key)
  } else if (action==='restore-local' && source && isAbsolute(source) && target && !extra.length && key) {
    result=await restoreLocal(source,key,target)
  } else {
    console.error('Check the environment and arguments in scripts/backup/README.md. Expected capture, verify BUNDLE or restore-local BUNDLE NEW_DIRECTORY.')
    process.exitCode=2
  }
  if (result) console.log(JSON.stringify({operation:action,verified:true,...result}))
} catch {
  // SDK errors can contain private URLs, IDs or credentials. Keep cron logs
  // free of source data, even if parsing an invalid account document fails.
  console.error('Roam backup operation failed. Check permissions, free space, key, source stability and bundle integrity.')
  process.exitCode=1
}
