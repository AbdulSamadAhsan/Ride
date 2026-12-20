import { LogOut } from 'lucide-react'
import { BusDriver } from '../../src/BusDriver.jsx'
import { Brand } from './Brand.jsx'
import { AccessError, busDriverRequest } from './client.js'
import './bus-workspace.css'

export default function BusWorkspace({session,logout}) {
  async function send(body) {
    try {
      return await busDriverRequest(body)
    } catch(error) {
      if(error instanceof AccessError)logout(error.message)
      throw error
    }
  }
  return <div className="staff-app bus-workspace">
    <header><Brand/><button onClick={()=>logout()}><LogOut size={18}/>Sign out</button></header>
    <main>
      <h1>Bus driver dashboard</h1>
      <p><bdi>{session.name}</bdi> · Assigned departures</p>
      <BusDriver dedicated auth={{key:session.key}} send={send} onChange={()=>{}}/>
    </main>
  </div>
}
