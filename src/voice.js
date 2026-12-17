// The server forwards the connection details. Audio goes directly between
// browsers, using a single audio stream and no recording or video tracks.
export class VoicePeer {
  id
  pc = new RTCPeerConnection({iceServers:[{urls:'stun:stun.cloudflare.com:3478'}]})
  mic
  audio = new Audio()
  closed = false
  onBlocked

  constructor(id, onState, onBlocked) {
    this.id = id
    this.onBlocked = onBlocked
    this.pc.ontrack = ({track})=>{
      if (this.closed || track.kind !== 'audio') return
      this.audio.srcObject = new MediaStream([track])
      this.play()
    }
    this.pc.onconnectionstatechange = ()=>{
      if (!this.closed) onState(this.pc.connectionState)
    }
  }

  async play() {
    try {
      await this.audio.play()
      if (!this.closed) this.onBlocked(false)
    } catch {
      if (!this.closed) this.onBlocked(true)
    }
  }

  async describe(offer) {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio:{echoCancellation:true, noiseSuppression:true, autoGainControl:true},video:false,
    })
    // The user can cancel while the permission sheet is still open.
    if (this.closed) {
      stream.getTracks().forEach(track=>track.stop())
      throw new Error('Call ended.')
    }
    this.mic = stream
    for (const track of stream.getAudioTracks()) this.pc.addTrack(track,stream)
    if (offer) await this.pc.setRemoteDescription({type:'offer',sdp:offer})
    const description = offer ? await this.pc.createAnswer() : await this.pc.createOffer()
    await this.pc.setLocalDescription(description)
    // Exchange one complete description instead of writing each candidate to
    // dispatch. A blocked STUN server must not stall same-network calls.
    if (this.pc.iceGatheringState !== 'complete') {
      await new Promise(resolve=>{
        const finish = ()=>{
          window.clearTimeout(timer)
          this.pc.onicegatheringstatechange = null
          resolve()
        }
        const timer = window.setTimeout(finish,3500)
        this.pc.onicegatheringstatechange = ()=>{
          if (this.pc.iceGatheringState === 'complete') finish()
        }
      })
    }
    const sdp = this.pc.localDescription?.sdp
    if (!sdp || !sdp.includes('a=candidate:')) throw new Error('No connection available. Try another network or use chat.')
    return sdp
  }

  connect(sdp) {
    return this.pc.setRemoteDescription({type:'answer',sdp})
  }

  mute(muted) {
    this.mic?.getAudioTracks().forEach(track=>{track.enabled = !muted})
  }

  close() {
    this.closed = true
    this.mic?.getTracks().forEach(track=>track.stop())
    this.audio.pause()
    this.audio.srcObject = null
    this.pc.close()
  }
}
