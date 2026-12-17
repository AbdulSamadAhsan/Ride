import assert from 'node:assert/strict'
import test from 'node:test'
import {CallSounds,toneSamples} from '../src/callSounds.js'

test('the bell has two distinct strikes and a rest, and the caller hears softer pulses',()=>{
  for (const hz of [44100,48000]) {
    const bell = toneSamples('ringtone',hz)
    const ringback = toneSamples('ringback',hz)
    const peak = (samples,at=0,duration=samples.length/hz)=>
      samples.subarray(Math.round(at*hz),Math.round((at+duration)*hz)).reduce((a,b)=>Math.max(a,Math.abs(b)),0)
    assert.equal(bell.length,hz*2.6)
    assert.equal(ringback.length,hz*3)
    assert.ok(peak(bell)<.5)
    assert.ok(peak(bell,0,.15)>.25 && peak(bell,.32,.15)>.25)
    assert.ok(peak(bell,.26,.03)<.14)
    assert.equal(peak(bell,1.6,1),0)
    assert.ok(peak(ringback) < peak(bell))
    assert.ok(peak(ringback,0,.4)>.1 && peak(ringback,.6,.4)>.1)
    assert.equal(peak(ringback,.4,.2),0)
    assert.equal(peak(ringback,1,2),0)
  }
})

function fixture(t,blocked=false) {
  const previous = Object.getOwnPropertyDescriptor(globalThis,'window')
  const sources=[]
  let context
  class Audio extends EventTarget {
    sampleRate = 16000
    currentTime = 20
    state = 'suspended'
    destination = {}
    constructor() {super();context=this}
    async resume() {
      if (blocked) throw new Error('No user activation')
      this.state = 'running'
      this.dispatchEvent(new Event('statechange'))
    }
    async suspend(){this.state='suspended'}
    async close(){this.state='closed'}
    createBuffer(_,length){
      const samples = new Float32Array(length)
      return {getChannelData:()=>samples}
    }
    createBufferSource(){
      const source = {
        connect(target){this.target=target},
        disconnect(){this.target=undefined},
        start(){this.playing=true},
        stop(at){if (at) this.until=at; else this.playing=false},
      }
      sources.push(source)
      return source
    }
  }
  Object.defineProperty(globalThis,'window',{configurable:true,value:{AudioContext:Audio}})
  t.after(()=>{
    if (previous) Object.defineProperty(globalThis,'window',previous)
    else delete globalThis.window
  })
  return {sounds:new CallSounds(),sources,context:()=>context,allow:()=>{blocked=false}}
}

test('user activation is silent, repeated alerts are bounded by expiry and cleanup is idempotent',async t=>{
  const {sounds,sources,context} = fixture(t)
  sounds.prime()
  assert.deepEqual([...sources[0].buffer.getChannelData(0)],[0])
  sources[0].onended()
  assert.equal(context().state,'suspended')
  sounds.ring('ringtone',Date.now()-1,()=>assert.fail('expired alert'))
  assert.equal(sources.length,1)
  const stopFirst = sounds.ring('ringtone',Date.now()+10000,()=>{})
  const first = sources.at(-1)
  assert.ok(first.loop && first.playing && first.until>20 && first.until<=30)
  const stopSecond = sounds.ring('ringback',Date.now()+120000,()=>{})
  const second = sources.at(-1)
  assert.ok(!first.target && !first.playing)
  assert.equal(second.until,65)
  stopFirst()
  assert.ok(second.playing && second.target)
  stopSecond()
  assert.ok(!second.playing && !second.target)
  assert.equal(context().state,'suspended')
  sounds.close()
  assert.equal(context().state,'closed')
})

test('blocked playback can be enabled without reviving a cancelled call',async t=>{
  const {sounds,sources,allow,context} = fixture(t,true)
  const states = []
  const play=()=>sounds.ring('ringtone',Date.now()+45000,s=>states.push(s))
  play()
  await Promise.resolve()
  assert.equal(states.at(-1),'blocked')
  allow()
  play()
  assert.equal(states.at(-1),'playing')
  assert.equal(sources[0].target,undefined)
  assert.equal(sources[1].target,context().destination)
  const count=states.length
  sounds.close()
  await Promise.resolve()
  assert.equal(sources[1].target,undefined)
  assert.equal(states.length,count)
})

test('unsupported audio never interrupts booking or the call UI',t=>{
  const {sounds}=fixture(t)
  delete window.AudioContext
  sounds.prime()
  let state
  sounds.ring('ringback',Date.now()+45000,s=>{state=s})
  assert.equal(state,'unavailable')
  sounds.close()
})
