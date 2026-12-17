const resumeWindowMs = 600

// A quick descending fifth, distinct from the longer rising call ringtone.
function chime(audio) {
  const rate = audio.sampleRate
  const buffer = audio.createBuffer(1,Math.ceil(rate*.72),rate)
  const samples = buffer.getChannelData(0)
  for (const [start,hz,decay] of [[0,1174.66,11],[.16,783.99,8]]) {
    const offset = Math.round(start*rate)
    for (let i=offset;i<samples.length;i++) {
      const t = (i-offset)/rate
      const phase = 2*Math.PI*hz*t
      const envelope = Math.min(1,t/.006,(samples.length-1-i)/(.03*rate))*Math.exp(-decay*t)
      samples[i] += envelope*(.31*Math.sin(phase)+.075*Math.sin(phase*2.01)*Math.exp(-5*t))
    }
  }
  return buffer
}

// Keep request alerts independent of the phone's ringtone and WebRTC stream.
export class RideBell {
  context
  source
  cancelResume

  prime() {
    if (this.source && this.context?.state==='running') return Promise.resolve(true)
    return this.start(true)
  }

  play() {
    return this.start(false)
  }

  async start(silent) {
    this.stop()
    try {
      if (!this.context || this.context.state==='closed') {
        const Context = window.AudioContext ?? (window).webkitAudioContext
        if (!Context) return false
        this.context = new Context()
      }
      const audio = this.context
      // A browser can leave resume() pending until a later click. Never queue
      // an audible buffer before it resolves, or revive a stale request on tap.
      const deadline = Date.now()+resumeWindowMs
      const resume = audio.resume().then(()=>true,()=>false)
      let cancel
      const timeout = new Promise(resolve=>{
        const timer = setTimeout(()=>resolve(false),resumeWindowMs)
        cancel = ()=>{clearTimeout(timer);resolve(false)}
        this.cancelResume = cancel
      })
      const ready = await Promise.race([resume,timeout])
      if (this.cancelResume!==cancel) return false
      this.stop()
      if (!ready || Date.now()>=deadline || audio.state!=='running') {
        this.close()
        return false
      }
      const source = audio.createBufferSource()
      this.source = source
      source.buffer = silent ? audio.createBuffer(1,1,audio.sampleRate) : chime(audio)
      source.connect(audio.destination)
      source.onended = ()=>{
        if (this.source!==source) return
        this.stop()
        if (audio.state==='running') void audio.suspend?.()?.catch(()=>{})
      }
      audio.onstatechange = ()=>{
        if (audio.state!=='running' && this.source===source) this.stop()
      }
      source.start()
      return true
    } catch {
      this.close()
      return false
    }
  }

  stop() {
    this.cancelResume?.()
    this.cancelResume = undefined
    if (this.context) this.context.onstatechange = null
    const source = this.source
    if (!source) return
    this.source = undefined
    source.onended = null
    source.disconnect()
    try {source.stop()} catch { /* Never started. */ }
  }

  close() {
    this.stop()
    const audio = this.context
    this.context = undefined
    if (audio && audio.state!=='closed') void audio.close?.()?.catch(()=>{})
  }
}
