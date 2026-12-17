import assert from 'node:assert/strict'
import test from 'node:test'
import {forecast,insights} from '../admin/src/insights.js'

const hour=3_600_000,week=7*24*hour
// Next hour crosses the Pakistan midnight boundary.
const next=Date.UTC(2026,9,11,19)
const now=next-25*60_000
function series(counts) {
  const first=next-counts.length*week
  return [{createdAt:first-hour},...counts.flatMap((count,i)=>
    Array.from({length:count},(_,n)=>({createdAt:first+i*week+n*1000})))]
}

test('history requirements and the historical average remain intact without a reliable trend',()=>{
  assert.deepEqual(forecast([],now),{next,samples:[],expected:null})
  assert.deepEqual(forecast(series([4]),now),{next,samples:[4],expected:null})
  assert.deepEqual(forecast(series([2,4,0,8,10]),now),{next,samples:[10,8,0,4,2],expected:4.8})
  for (const counts of [[3,3,3,3,3,3],[0,0,0,0,0,0],[0,0,0,0,1,2],[2,9,3,8,1,10],[1,2,3,4,5,1]]) {
    assert.equal(forecast(series(counts),now).trend,undefined)
  }
})

test('a local fit predicts rising and falling counts, never negative requests',()=>{
  const rising=forecast(series([2,4,6,8,10,12]),now)
  assert.equal(rising.expected,7)
  assert.deepEqual(rising.trend,{expected:14,meanError:0,baselineError:5})
  const falling=forecast(series([11,9,7,5,3,1]),now)
  assert.equal(falling.expected,6)
  assert.equal(falling.trend.expected,0)
  assert.equal(falling.trend.meanError,0)
})

test('validation uses only earlier counts for each prediction before refitting on all observed weeks',()=>{
  const result=forecast(series([2,4,6,8,10,13]),now)
  // Prior predictions are 8, 10 and 12, with only the last off by one.
  assert.equal(result.trend.meanError,1/3)
  assert.equal(result.trend.baselineError,16/3)
  assert.ok(result.trend.expected>14)
  assert.equal(result.expected,43/6)
})

test('only hourly timestamps in the last eight comparable weeks contribute, independent of the report period',()=>{
  const rows=series([50,1,2,3,4,5,6,7,8])
  rows.push({createdAt:next-week+hour},{createdAt:next-week-1},{createdAt:now},{createdAt:next})
  const report=forecast(rows,now)
  assert.equal(report.next,next)
  assert.deepEqual(report.samples,[8,7,6,5,4,3,2,1])
  assert.equal(report.trend.expected,9)
  const data={now,rides:rows,payments:[]}
  for (const period of [1,7,30]) assert.deepEqual(insights(data,period).forecast,report)
  const privateRides=rows.map(({createdAt})=>new Proxy({createdAt},{
    get(target,key) {assert.equal(key,'createdAt');return target[key]},
  }))
  assert.deepEqual(forecast(privateRides.reverse(),now),report)
})
