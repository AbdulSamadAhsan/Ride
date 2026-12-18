import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import test from 'node:test'
import {makeDispatch} from '../api/dispatch.mjs'
import {blobAccounts,makeAccounts,passwordRecord} from '../shared/accounts.mjs'
import {makeStore} from '../shared/store.mjs'

const target=process.env.ROAM_TEST_PG_URL
const secret=()=>randomBytes(32).toString('hex')
const plan={
  pickup:{name:'F-7 Markaz',lat:33.7214,lon:73.0558},
  dropoff:{name:'Centaurus Mall',lat:33.70778,lon:73.04964},
  riders:1,vehicle:0,when:null,
}

// Opt in with a separate, empty, local *_test database with the schema installed.
// Never use the runtime or migration URLs, or override connection fields via a query.
async function testDatabase(t) {
  const url=new URL(target)
  assert.ok(['postgresql:','postgres:'].includes(url.protocol))
  assert.ok(['localhost','127.0.0.1','[::1]'].includes(url.hostname))
  assert.ok(/^\/[a-z0-9_]+_test$/.test(url.pathname) && !url.search && !url.hash)
  const {Pool}=await import('pg')
  const pool=new Pool({connectionString:target,max:5,connectionTimeoutMillis:5000})
  let seeded=false
  t.after(async()=>{
    try {
      if(seeded) await pool.query('TRUNCATE roam.documents')
    } finally { await pool.end() }
  })
  const check=await pool.query('SELECT current_database() AS db, host(inet_server_addr()) AS addr')
  assert.equal(check.rows[0].db,url.pathname.slice(1))
  assert.ok(['127.0.0.1','::1'].includes(check.rows[0].addr))
  assert.equal((await pool.query('SELECT 1 FROM roam.documents LIMIT 1')).rowCount,0,
    'Provide an empty, disposable test database')
  await pool.query(`INSERT INTO roam.documents(path,body) VALUES
    ('dispatch/pk/active-v1.json','{"rides":[],"archives":[]}'),
    ('dispatch/pk/accounts-v1.json','{"users":[],"sessions":[],"riders":[],"failures":[]}')`)
  seeded=true
  await pool.query(`INSERT INTO roam.control(singleton,phase) VALUES(true,'active')
    ON CONFLICT(singleton) DO UPDATE SET phase='active'`)
  return pool
}

test('PostgreSQL dispatch with synthetic accounts, concurrent payments and archived rides',
  {skip:!target},async t=>{
    const {postgresIO,bridgeRequest,switchKey}=await import('../shared/postgres.mjs')
    const pool=await testDatabase(t)
    const io=postgresIO(pool)
    const root='dispatch/pk/active-v1.json'
    const missing='dispatch/pk/archive-v1/'+secret()+'.json'
    const {etag}=await io.head(root)
    await assert.rejects(io.get(missing))
    await assert.rejects(io.put(root,'{}',{allowOverwrite:false}))
    await pool.query("UPDATE roam.control SET phase='staged'")
    await assert.rejects(io.get(root))
    await assert.rejects(io.head(root))
    await assert.rejects(io.put(root,'{}',{ifMatch:etag}))
    await assert.rejects(io.put(missing,'{}',{allowOverwrite:false}))
    // The actual switch must wait for an in-flight request, even when it fails.
    const canSwitch=async()=>(await pool.query(
      'SELECT pg_try_advisory_xact_lock($1) AS ready',[switchKey])).rows[0].ready
    await assert.rejects(bridgeRequest(pool,async phase=>{
      assert.equal(phase,'staged')
      assert.equal(await canSwitch(),false)
      throw new Error('Failed request')
    }),/Failed request/)
    assert.equal(await canSwitch(),true)
    await pool.query("UPDATE roam.control SET phase='active'")
    await bridgeRequest(pool,async(phase,client)=>{
      assert.equal(phase,'active')
      assert.equal((await postgresIO(client).head(root)).etag,etag)
      await assert.rejects(postgresIO(client).get(missing))
    })
    let time=Date.UTC(2026,11,14,12)
    const now=()=>time
    const admin={email:'office@example.test',password:secret()}
    const adminPassword=await passwordRecord(admin.password)
    const cookies=new Map()
    let post,store,storage
    function restart() {
      const io=postgresIO(pool)
      store=makeStore({...io,now})
      storage=blobAccounts(io)
      const accounts=makeAccounts({storage,adminEmail:admin.email,adminPassword,now})
      post=makeDispatch({...store,accounts,now,reviewEnv:{}})
    }
    restart()
    async function send(body,expected=200) {
      const result=await post(new Request('https://roam.invalid/api/dispatch',{
        method:'POST',body:JSON.stringify(body),
        headers:{'Content-Type':'application/json',cookie:[...cookies.values()].join('; ')},
      }))
      for(const header of result.headers.getSetCookie()) {
        cookies.set(header.split('=')[0],header.split(';')[0])
      }
      const raw=await result.text()
      assert.doesNotMatch(raw,/"(?:passwordHash|password|cookieHash|riderKey|historyOwner|driverHash)"\s*:/)
      if(expected==='race') return result.status
      const data=JSON.parse(raw)
      assert.equal(result.status,expected,body.action+' '+(data.error??''))
      return data
    }

    const credentials={email:'rider@example.test',password:secret()}
    const rider=await send({action:'registerRider',...credentials,name:'آمنہ',remember:true})
    const driver=await send({action:'registerDriver',cnic:'12345-1234567-1',email:'driver@example.test',password:secret(),
      driver:{name:'Ali',plate:'ISB-001',car:'Silver Alto',vehicle:0},remember:true})
    const {key}=await send({action:'loginAdmin',...admin})
    const office=(action,fields={})=>send({action,key,...fields})
    const auth={riderId:rider.token,riderKey:rider.key}
    const customer=(action,fields={})=>send({action,...auth,token:rider.token,...fields})
    const drive=(action,fields={})=>send({action,key:driver.key,token:driver.token,...fields})
    const before=await storage.read(true)
    assert.equal(before.data.riders.length,1)
    assert.equal(before.data.users.length,1)
    assert.ok(!JSON.stringify(before.data).includes(credentials.password))
    const {accounts}=await office('adminAccounts')
    const targetRider={role:'rider',accountId:accounts.find(a=>a.role==='rider').id}
    await office('setSuspension',{...targetRider,suspended:true,reason:'Test suspension'})
    assert.equal(await storage.write(before.data,before.version),false)
    restart()
    await send({action:'create',...auth,token:secret(),plan},403)
    await office('setSuspension',{...targetRider,suspended:false})

    const {catalog}=await send({action:'catalog'})
    const category={...catalog.categories[0],waitFreeMinutes:1,waitPerMinuteCents:500}
    await office('saveCategory',{revision:0,category})
    await office('saveTopUpAccounts',{accounts:{revision:0,easypaisa:{title:'Test',number:'03001234567'}}})
    const amount=12345
    await customer('requestTopUp',{method:'easypaisa',revision:1,amountCents:amount,reference:'PG-123'})
    const [transfer]=(await office('adminOverview')).topUps
    const approve=()=>send({action:'reviewTopUp',key,id:transfer.id,decision:'confirmed'},'race')
    assert.deepEqual((await Promise.all([approve(),approve()])).sort(),[200,409])
    assert.equal((await customer('wallet')).walletBalanceCents,amount)

    const token=secret()
    const {ride}=await customer('create',{plan,token,historyToken:rider.token,requirePin:true,
      expectedWalletCents:amount,catalogRevision:1})
    const {id}=ride
    assert.deepEqual(await customer('wallet'),{walletBalanceCents:0,walletReservedCents:amount})
    const {ride:accepted}=await drive('accept',{id})
    assert.equal(accepted.riderName,'آمنہ')
    await drive('arrive',{id})
    restart()
    assert.equal((await send({action:'resumeRider',key:rider.key,token:rider.token})).persistent,true)
    assert.equal((await drive('resumeDriver')).persistent,true)
    time+=60_001
    const {ride:{startPin}}=await customer('status',{token})
    const {ride:started}=await drive('start',{id,pin:startPin})
    assert.equal(started.earnings.netCents,accepted.earnings.netCents+500)
    const {otp}=await customer('endOtp',{id,token})
    const {ride:{fare}}=await drive('finish',{id,otp})
    assert.equal(fare.walletPaidCents,amount)
    assert.equal(fare.totalCents,ride.quoteCents+500)

    // Move the first ride to an archive before collecting its remaining fare.
    const snapshot=await store.read(true)
    for(let i=1;i<=256;i++) snapshot.rides.push({
      id:secret().slice(0,24),owner:secret(),status:'expired',createdAt:time,expiresAt:time+i,
    })
    time+=2*3600_000
    assert.ok(await store.write(snapshot.rides,snapshot.version,snapshot))
    const archived=await store.read(true,{action:'collect',id})
    assert.match(archived.path,/^dispatch\/pk\/archive-v1\//)
    const cashReceivedCents=fare.totalCents-amount+111
    const collect=()=>drive('collect',{id,method:'cash',cashReceivedCents})
    const [first,second]=await Promise.all([collect(),collect()])
    assert.deepEqual(first,second)
    assert.equal(await store.write(archived.rides,archived.version,archived),false)
    await customer('rate',{id,rating:5})
    restart()
    const history=await customer('riderHistory')
    assert.equal(history.rides.length,1)
    assert.equal(history.rides[0].rating,5)
    assert.equal(history.rides[0].fare.walletCreditCents,111)
    assert.deepEqual(await customer('wallet'),{walletBalanceCents:111,walletReservedCents:0})
    assert.deepEqual((await drive('driverHistory')).rides.map(r=>r.id),[id])
    assert.equal((await drive('driverFunds')).heldCents,cashReceivedCents)
    const overview=await office('adminOverview')
    assert.equal(overview.rides.length,257)
    assert.equal(overview.topUps[0].status,'confirmed')
    assert.equal(overview.catalog.categories[0].waitPerMinuteCents,500)
    // The original archived receipt remains the sole source of the credit,
    // even across service restarts and parallel decisions by two admin tabs.
    const deposit={id,amountCents:1212,collector:'company'}
    await customer('requestCashTopUp',deposit)
    restart()
    const pending=(await office('adminOverview')).topUps.find(t=>t.rideId===id)
    assert.equal(pending.status,'pending')
    assert.equal(pending.riderId,targetRider.accountId)
    const review={action:'reviewCashTopUp',...deposit,decision:'confirmed'}
    await send({...review,token:driver.token,key:driver.key},401)
    assert.equal((await drive('driverHistory')).rides[0].cashTopUp,undefined)
    assert.equal((await customer('wallet')).walletBalanceCents,111)
    const decide=()=>send({...review,key},'race')
    assert.deepEqual((await Promise.all([decide(),decide()])).sort(),[200,409])
    restart()
    assert.equal((await customer('wallet')).walletBalanceCents,111+deposit.amountCents)
    assert.equal((await drive('driverFunds')).heldCents,cashReceivedCents)
    assert.equal((await office('adminOverview')).topUps.find(t=>t.rideId===id).status,'confirmed')
    assert.equal((await store.read(false,{action:'list'})).office.topUps.length,1)
    assert.equal((await send({action:'loginRider',...credentials})).token,rider.token)
  })
