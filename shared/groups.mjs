import {createHash,randomBytes} from 'node:crypto'
import {walletState} from './totals.mjs'
import {validAmount} from './top-ups.mjs'
import {asciiDigits} from './phone.mjs'

export const groupActions=['riderGroups','createGroup','joinGroup','leaveGroup','rotateGroupInvite','removeGroupMember','allocateGroupFunds']
const id=()=>randomBytes(16).toString('hex')
const invite=()=>randomBytes(12).toString('base64url')
const validId=value=>typeof value==='string' && /^[a-f0-9]{32}$/.test(value)
const fail=(error,status=400)=>({error,status})
const unavailable=()=>fail('This group or member is unavailable. Refresh your groups.',404)
function label(value) {
  const name=typeof value==='string'?value.trim():''
  return !name || name.length>40 || /[\x00-\x1f\x7f-\x9f@<>]|https?:|www\.|(?:\d[\s().+-]*){7,}|[\w-]{32,}/i.test(asciiDigits(name)) ? '' : name
}

// The owner sees the current one-use invitation and member aliases. A member
// sees only their own membership. Never return wallet identifiers or logins.
function groupsFor(groups,profile) {
  return groups.flatMap(({id,type,name,owner,ownerName,inviteCode,members})=>{
    const summary={id,type,name,ownerName}
    if (owner===profile) return [{...summary,isOwner:true,inviteCode,
      members:members.map(({id,name,joinedAt})=>({id,name,joinedAt}))}]
    const self=members.find(m=>m.profile===profile)
    return self ? [{...summary,isOwner:false,memberId:self.id,joinedAt:self.joinedAt}] : []
  })
}

async function allocate(book,groups,body,profile,limit,available,activeRider,time) {
  const {groupId,memberId,amountCents,expectedBalanceCents,requestId}=body
  if (!validId(groupId) || !validId(memberId) || !validId(requestId) || !validAmount(amountCents) ||
      !Number.isSafeInteger(expectedBalanceCents) || expectedBalanceCents<0 || body.confirmed!==true) {
    return fail('Review the member and amount, then confirm this transfer.')
  }
  // Scope the retry key to this owner. A retry after membership changes or
  // spending can only retrieve the original receipt, never send money again.
  const debitId=createHash('sha256').update('roam:group:'+profile+':'+requestId).digest('hex').slice(0,32)
  const entries=book.topUps ??= []
  const previous=entries.find(item=>item.id===debitId)
  if (previous) {
    if (previous.profile!==profile || previous.method!=='group' || previous.groupId!==groupId ||
        previous.memberId!==memberId || previous.amountCents!==-amountCents ||
        previous.expectedBalanceCents!==expectedBalanceCents) {
      return fail('This transfer reference was already used. Check wallet activity.',409)
    }
    return {duplicate:true,reference:previous.reference}
  }
  const group=groups.find(g=>g.id===groupId && g.owner===profile)
  const member=group?.members.find(m=>m.id===memberId)
  if (!member || member.profile===profile) return unavailable()
  if (!limit || amountCents>limit) return fail('This amount exceeds the current group transfer limit.',409)
  if (available!==expectedBalanceCents || amountCents>available) return fail('Check your available wallet balance and review the amount again.',409)
  const active=await activeRider(member.profile)
  if (!active) return fail('This member cannot receive wallet funds right now.',409)
  const reference='GRP-'+debitId.slice(0,16).toUpperCase()
  const receipt={reference,method:'group',groupName:group.name,status:'confirmed',createdAt:time,reviewedAt:time}
  // Both signed entries commit under the same root version as bookings.
  entries.unshift(
    {...receipt,id:debitId,profile,amountCents:-amountCents,groupId,memberId,expectedBalanceCents,counterpart:member.name},
    {...receipt,id:id(),profile:member.profile,amountCents,counterpart:group.ownerName},
  )
  return {reference}
}

export async function riderGroups({book,body,profile,riderName,time,rules,rides,activeRider}) {
  const groups=book.groups ??= []
  const {action,groupId,memberId}=body
  const groupLimitCents=validAmount(rules?.groupLimitCents)?rules.groupLimitCents:0
  const display=label(riderName)?.split(/\s+/)[0] || 'Rider'
  const balance=()=>walletState(rides,time,book.topUps,profile)
  let transfer
  if (action==='createGroup') {
    const name=label(body.name)
    if (!name || !['family','corporate'].includes(body.type)) return fail('Choose a group type and a name without contact details.')
    if (groups.some(g=>g.owner===profile && g.name.toLowerCase()===name.toLowerCase())) {
      return fail('You already have a group with this name.',409)
    }
    groups.unshift({id:id(),name,type:body.type,owner:profile,ownerName:display,inviteCode:invite(),members:[]})
  } else if (action==='joinGroup') {
    const code=typeof body.inviteCode==='string'?body.inviteCode.trim():''
    const group=groups.find(g=>g.inviteCode===code)
    if (!group) return fail('This invitation is invalid or already used. Request a new code from the owner.',404)
    if (group.owner===profile || group.members.some(m=>m.profile===profile)) return fail('You already belong to this group.',409)
    group.members.push({id:id(),profile,name:display,joinedAt:time})
    group.inviteCode=invite()
  } else if (action==='allocateGroupFunds') {
    transfer=await allocate(book,groups,body,profile,groupLimitCents,balance().walletBalanceCents,activeRider,time)
    if (transfer.error) return transfer
  } else if (action!=='riderGroups') {
    const group=groups.find(g=>g.id===groupId)
    if (!group) return unavailable()
    if (action==='leaveGroup' && group.owner!==profile) {
      const self=group.members.find(m=>m.profile===profile && m.id===memberId)
      if (!self) return unavailable()
      group.members.splice(group.members.indexOf(self),1)
    } else {
      if (group.owner!==profile) return unavailable()
      if (action==='rotateGroupInvite') group.inviteCode=invite()
      else if (action==='removeGroupMember') {
        const index=group.members.findIndex(m=>m.id===memberId)
        if (index<0) return unavailable()
        group.members.splice(index,1)
        group.inviteCode=invite()
      } else if (action==='leaveGroup' && body.disband===true) groups.splice(groups.indexOf(group),1)
      else return fail('Confirm closing the group.')
    }
  }
  return {groups:groupsFor(groups,profile),groupLimitCents,...balance(),...(transfer && {transfer})}
}
