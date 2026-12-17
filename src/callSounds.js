// Render a short loop locally. A native audio loop keeps its rhythm even when
// the browser throttles timers. These samples never enter the WebRTC stream.
export function toneSamples(tone, rate) {
  const bell = tone === 'ringtone'
  const samples = new Float32Array(Math.round(rate * (bell ? 2.6 : 3)))
  function note(start, length, hz, level, decay) {
    const offset = Math.round(start*rate)
    const count = Math.round(length*rate)
    for (let i=0;i<count;i++) {
      const t = i/rate
      const envelope = Math.min(1,t/.009,(length-t)/.035) * Math.exp(-decay*t)
      samples[offset+i] += Math.sin(2*Math.PI*hz*t)*level*envelope
    }
  }
  if (bell) {
    // Two strikes of a bright bell with a quieter, slightly detuned overtone.
    for (const [start,hz] of [[0,784],[.32,988]]) {
      note(start,1.25,hz,.29,3.8)
      note(start,.72,hz*2.01,.085,6.5)
      note(start,.46,hz*3.19,.045,10)
    }
  } else {
    // A softer double pulse for the caller waiting for an answer.
    for (const start of [0,.6]) {
      note(start,.4,440,.095,0)
      note(start,.4,480,.095,0)
    }
  }
  return samples
}

export class CallSounds {
  context
  stop
  primed = false

  audio() {
    if (!this.context || this.context.state === 'closed') {
      const Context = window.AudioContext ?? (window).webkitAudioContext
      if (!Context) throw new Error('Audio unavailable')
      this.context = new Context()
    }
    return this.context
  }

  // Unlock audio during an actual tap, before a network request or mic prompt
  // loses user activation. Leave the audio device idle until a call arrives.
  prime() {
    if (this.primed || this.stop) return
    try {
      const audio = this.audio()
      const silent = audio.createBufferSource()
      silent.buffer = audio.createBuffer(1,1,audio.sampleRate)
      silent.connect(audio.destination)
      silent.onended = ()=>{
        silent.disconnect()
        if (audio !== this.context) return
        this.primed = true
        if (!this.stop) void audio.suspend().catch(()=>{})
      }
      silent.start()
      void audio.resume().catch(()=>{})
    } catch { /* The visual alert and voice controls still work. */ }
  }

  ring(tone, expiresAt, status) {
    this.stop?.()
    const remaining = Math.min(45_000, expiresAt-Date.now())
    if (!(remaining>0)) return
    try {
      const audio = this.audio()
      const samples = toneSamples(tone,audio.sampleRate)
      const buffer = audio.createBuffer(1,samples.length,audio.sampleRate)
      buffer.getChannelData(0).set(samples)
      const source = audio.createBufferSource()
      source.buffer = buffer
      source.loop = true
      source.connect(audio.destination)
      const update = ()=>{
        if (this.stop === stop) status(audio.state==='running' ? 'playing' : 'blocked')
      }
      const stop = ()=>{
        if (this.stop !== stop) return
        this.stop = undefined
        audio.removeEventListener('statechange',update)
        source.onended = null
        source.disconnect()
        try { source.stop() } catch { /* The source never started. */ }
        if (audio.state!=='closed') void audio.suspend().catch(()=>{})
      }
      this.stop = stop
      audio.addEventListener('statechange',update)
      source.onended = stop
      source.start()
      source.stop(audio.currentTime+remaining/1000)
      update()
      void audio.resume().then(update,update)
      return stop
    } catch {
      this.close()
      status('unavailable')
    }
  }

  close() {
    const audio = this.context
    this.context = undefined
    this.primed = false
    this.stop?.()
    if (audio && audio.state!=='closed') void audio.close().catch(()=>{})
  }
}

export const callSounds = new CallSounds()
