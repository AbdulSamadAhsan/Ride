import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {test} from 'node:test'
import {makeDispatch} from '../api/dispatch.mjs'
import {defaultCatalog} from '../shared/catalog.mjs'
import {validateRules} from '../shared/rules.mjs'
import {calculateFare} from '../shared/fare.mjs'

const secret=()=>randomBytes(32).toString('hex')
const user=()=>{const token=secret();return {token,riderId:token,riderKey:secret()}}
const rider=user(),other=user(),profile=secret()
const plan={pickup:{name:'F-7',lat:33.7214,lon:73.0558},dropoff:{name:'Centaurus',lat:33.70778,lon:73.04964},when:null,riders:1,vehicle:0}
const rules={riderPassCents:5000,riderPassPercent:28}
const duration=30*86400000
const buy={action:'buyRiderPass',requestId:secret().slice(0,32),amountCents:5000,percent:28,expectedBalanceCents:15000,confirmed:true}
function fixture() {
  let time=Date.now(),suspended=false
  let state={version:0,archives:[],rides:[],catalog:{...defaultCatalog,rules},
    office:{payments:[],cases:[],topUps:[{id:secret(),method:'admin',profile,amountCents:15000,status:'confirmed',createdAt:time},
      {id:secret(),method:'bank',profile,amountCents:90000,status:'pending',createdAt:time}]}}
  const handle=makeDispatch({
    now:()=>time,
    accounts:{async authorize(role,{key,token}) {
      if (role==='rider' && token===rider.token && key===rider.riderKey) return {owner:profile,profile,suspended,name:'Amina'}
      if (role==='rider' && token===other.token && key===other.riderKey) return {owner:other.riderKey,profile:other.riderKey,name:'Sana'}
      return Response.json({error:'Sign in.'},{status:403})
    }},
    read:async()=>structuredClone(state),
    write:async(rides,expected,snapshot)=>{
      if (expected!==state.version) return false
      state={...snapshot,rides,version:expected+1}
      return true
    },
  })
  async function send(body,status=200,actor=rider) {
    const response=await handle(new Request('https://example.test/api/dispatch',{
      method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({...actor,...body})}))
    const data=await response.json()
    assert.equal(response.status,status,data.error??body.action)
    return data
  }
  const wallet=()=>send({action:'wallet',checkout:true})
  const create=(promoCode,status,actor=rider)=>send({action:'create',plan,token:secret(),historyToken:actor.token,promoCode},status,actor)
  return {send,wallet,create,setRules:r=>{state.catalog.rules=r},suspend:()=>{suspended=true},state:()=>state,advance:n=>{time+=n}}
}

test('passes are off by default and require explicit payment by an active signed-in rider at current terms',async()=>{
  const f=fixture()
  f.setRules({})
  assert.equal((await f.wallet()).riderPass,undefined)
  await f.send(buy,409)
  await f.create('PASS',409)
  f.setRules(rules)
  assert.equal((await f.wallet()).riderPass.active,false)
  await f.send(buy,403,{token:secret()})
  await f.send(buy,403,{...rider,riderKey:other.riderKey})
  await f.send({...buy,confirmed:false},400)
  await f.send({...buy,expectedBalanceCents:15500},409)
  await f.send({...buy,amountCents:1},409)
  await f.send({...buy,percent:99},409)
  await f.send({...buy,expectedBalanceCents:0},409,other)
  f.suspend()
  await f.send(buy,403)
  assert.equal(f.state().version,0)
  assert.throws(()=>validateRules({promotions:[{code:'pass',percent:5,cap:125,first:false}]}))
})

test('one wallet debit wins concurrent purchases, expiry lets the rider renew and old requests never renew automatically',async()=>{
  const f=fixture()
  const results=await Promise.all([f.send(buy),f.send(buy)])
  assert.equal(results.filter(r=>r.duplicate).length,1)
  assert.equal(f.state().version,1)
  assert.equal((await f.wallet()).walletBalanceCents,10000)
  const receipt=(await f.send({action:'riderHistory'})).topUps.find(t=>t.method==='riderPass')
  assert.equal(receipt.amountCents,-5000)
  assert.equal(receipt.expiresAt-receipt.createdAt,duration)
  assert.equal(receipt.profile,undefined)
  assert.equal(receipt.expectedBalanceCents,undefined)
  const renew={...buy,requestId:secret().slice(0,32),expectedBalanceCents:10000}
  await f.send(renew,409)
  f.advance(duration-1)
  assert.equal((await f.wallet()).riderPass.active,true)
  f.advance(1)
  assert.equal((await f.wallet()).riderPass.active,false)
  await f.create('PASS',409)
  assert.equal((await f.send(buy)).duplicate,true)
  assert.equal((await f.send(renew)).walletBalanceCents,5000)
})

test('only an active owner gets PASS at checkout and it applies exactly one discount at the purchased rate',async()=>{
  const f=fixture()
  await f.send(buy)
  f.setRules({})
  assert.equal((await f.wallet()).riderPass.offer.percent,28)
  await f.create('PASS',409,other)
  await f.create('PASS+ROAM10',400)
  const fare=calculateFare(plan)
  const {ride}=await f.create('  pass  ')
  assert.equal(ride.quotePromoCode,'PASS')
  assert.equal(ride.quoteDiscountCents,Math.round(fare.totalCents*.28))
  assert.equal(ride.quoteCents,fare.totalCents-ride.quoteDiscountCents)
  assert.equal((await f.wallet()).walletReservedCents,10000)
})

test('reserved or unconfirmed wallet funds cannot pay for a monthly pass',async()=>{
  const f=fixture()
  await f.create(undefined)
  assert.equal((await f.wallet()).walletBalanceCents,0)
  await f.send({...buy,expectedBalanceCents:0},409)
  assert.equal(f.state().office.topUps.length,2)
})

test('new and historical pass purchases appear before older transactions without moving stored receipts',async()=>{
  const f=fixture()
  const entries=f.state().office.topUps
  // Include enough older transactions to fill the first wallet page.
  for(let i=1;i<=5;i++) entries.push({...entries[1],id:secret(),createdAt:entries[1].createdAt-i})
  await f.send(buy)
  const history=async()=>(await f.send({action:'riderHistory',walletOnly:true})).topUps
  assert.equal((await history())[0].method,'riderPass')
  const ledger=f.state().office.topUps
  // Older releases appended pass debits to the end of the ledger.
  const debit=ledger.shift()
  debit.createdAt++
  ledger.push(debit)
  f.advance(1)
  const original=structuredClone(ledger)
  const firstPage=(await history()).slice(0,5)
  assert.equal(firstPage[0].id,debit.id)
  assert.equal(firstPage[0].amountCents,-buy.amountCents)
  assert.deepEqual(f.state().office.topUps,original)
  assert.equal((await f.wallet()).walletBalanceCents,10000)
})
