// Existing ride fixtures inject known drivers and operators without spending
// time on password hashing. Account integration tests use real authentication.
import {createHash} from 'node:crypto'
import {makeDispatch as dispatch} from '../api/dispatch.mjs'
const hash=value=>createHash('sha256').update(value).digest('hex')
export function makeDispatch({keyHash,officeHash,...options}) {
  return dispatch({...options,sourceSalt:keyHash,accounts:{
    async authorize(role,body){
      const admin=role==='admin'
      const expected=admin?officeHash:keyHash
      if(!expected || (admin && expected===keyHash) || typeof body.key!=='string' || hash(body.key)!==expected) {
        return Response.json({error:'Session unavailable.'},{status:403,headers:{'Cache-Control':'no-store'}})
      }
      return admin ? {} : {owner:hash('driver:'+body.token)}
    }
  }})
}
