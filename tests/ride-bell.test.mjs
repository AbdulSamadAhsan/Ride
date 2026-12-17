import assert from 'node:assert/strict'
import test from 'node:test'
import { RideBell } from '../src/rideBell.js'

function fixture(t) {
  const previous = Object.getOwnPropertyDescriptor(globalThis,'window')
  const bell = new RideBell()
  const contexts = []
  const sources = []
  const browser = {blocked:false, pending:false}
  class Audio {
    sampleRate = 44100
    state = 'suspended'
    destination = {}
    constructor(){contexts.push(this)}
    async resume(){
      if (browser.blocked) throw new Error('Activation required')
      if (browser.pending) await new Promise(resolve=>{this.allow=resolve})
      if (this.state!=='closed') this.state = 'running'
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
        stop(){this.playing=false},
      }
      sources.push(source)
      return source
    }
  }
  Object.defineProperty(globalThis,'window',{configurable:true,value:{AudioContext:Audio}})
  t.after(()=>{
    bell.close()
    if (previous) Object.defineProperty(globalThis,'window',previous)
    else delete globalThis.window
  })
  return {bell,contexts,sources,browser}
}

test('activation is silent, then one descending chime plays and releases the audio device',async t=>{
  const {bell,contexts,sources} = fixture(t)
  assert.equal(await bell.prime(),true)
  assert.deepEqual([...sources[0].buffer.getChannelData(0)],[0])
  sources[0].onended()
  const [audio] = contexts
  assert.equal(audio.state,'suspended')
  assert.equal(await bell.play(),true)
  assert.equal(contexts.length,1)
  const sound = sources[1]
  assert.ok(sound.playing && !sound.loop && sound.target===audio.destination)
  const samples = sound.buffer.getChannelData(0)
  const segment = time=>samples.subarray(Math.round(time*audio.sampleRate),Math.round((time+.07)*audio.sampleRate))
  const peak = s=>s.reduce((p,n)=>Math.max(p,Math.abs(n)),0)
  const cycles = s=>s.reduce((n,v,i)=>n+Number(v>0 && s[i-1]<=0),0)
  assert.ok(samples.length<audio.sampleRate && peak(samples)<.5)
  assert.ok(peak(segment(0))>.25 && peak(segment(.16))>.25 && peak(segment(.65))<.01)
  assert.ok(cycles(segment(0))>cycles(segment(.16))*1.3)
  assert.equal(await bell.prime(),true)
  assert.equal(sources.length,2)
  sound.onended()
  assert.ok(!sound.playing && !sound.target)
  assert.equal(audio.state,'suspended')
})

test('denied or unsupported audio never throws and a later tap can enable future alerts',async t=>{
  const {bell,browser,sources} = fixture(t)
  browser.blocked = true
  assert.equal(await bell.play(),false)
  browser.blocked = false
  window.webkitAudioContext = window.AudioContext
  delete window.AudioContext
  assert.equal(await bell.prime(),true)
  assert.equal(sources.length,1)
  assert.equal(sources[0].buffer.getChannelData(0).length,1)
  bell.close()
  delete window.webkitAudioContext
  assert.equal(await bell.prime(),false)
  assert.equal(await bell.play(),false)
  bell.close()
})

test('an unresolved autoplay prompt times out and never queues a bell for the next tap',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const {bell,browser,contexts,sources} = fixture(t)
  browser.pending = true
  const pending = bell.play()
  t.mock.timers.tick(600)
  assert.equal(await pending,false)
  browser.pending = false
  contexts[0].allow()
  assert.equal(await bell.prime(),true)
  assert.equal(sources.length,1)
  assert.equal(sources[0].buffer.getChannelData(0).length,1)
})

test('a background tab resuming before its delayed timeout still drops an expired chime',async t=>{
  const {bell,browser,contexts,sources} = fixture(t)
  let now = Date.now()
  t.mock.method(Date,'now',()=>now)
  browser.pending = true
  const pending = bell.play()
  now += 5000
  contexts[0].allow()
  assert.equal(await pending,false)
  assert.equal(sources.length,0)
})

test('a prompt overtaken by a tap or a closed dashboard cannot start stale audio',async t=>{
  const {bell,browser,contexts,sources} = fixture(t)
  browser.pending = true
  const first = bell.play()
  browser.pending = false
  assert.equal(await bell.prime(),true)
  contexts[0].allow()
  assert.equal(await first,false)
  browser.pending = true
  const second = bell.play()
  bell.close()
  bell.close()
  contexts[0].allow()
  assert.equal(await second,false)
  assert.equal(sources.length,1)
  assert.equal(contexts[0].state,'closed')
})

test('an interruption or replacement disconnects only the active request chime',async t=>{
  const {bell,contexts,sources} = fixture(t)
  assert.equal(await bell.play(),true)
  const oldEnd = sources[0].onended
  assert.equal(await bell.play(),true)
  oldEnd()
  assert.ok(!sources[0].playing && !sources[0].target)
  assert.ok(sources[1].playing)
  contexts[0].state = 'interrupted'
  contexts[0].onstatechange()
  assert.ok(!sources[1].playing && !sources[1].target)
  assert.equal(await bell.play(),true)
  bell.close()
  assert.ok(!sources[2].playing && !sources[2].target)
})
