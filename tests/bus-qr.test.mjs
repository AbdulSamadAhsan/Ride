import test from 'node:test'
import assert from 'node:assert/strict'
import {createElement} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {QRCodeSVG} from 'qrcode.react'
import {boardingQR,decodeTicket,matchBoardingQR} from '../src/bus-qr.mjs'

const ticket={
  id:'8f301ab941f8d5ca0bbdc922',status:'booked',from:2,to:3,
  trip:{id:'01a69cee4674507595538c1f',status:'scheduled'},
  name:'Passenger',code:'012345',totalCents:19700,seats:[8,9],
}
const trip={id:ticket.trip.id,status:'boarding',stopIndex:2,tickets:[{id:ticket.id,from:2,status:'booked'}]}
const payload=boardingQR(ticket)

test('bus QR carries only the departure, ticket and code, and disappears after boarding or cancellation',()=>{
  assert.equal(payload,'ROAM:BUS:1:01A69CEE4674507595538C1F:8F301AB941F8D5CA0BBDC922:012345')
  for(const status of ['cancelled','missed','boarded','completed'])assert.equal(boardingQR({...ticket,status}),undefined)
  for(const code of ['',undefined,'123','1234567','789012\n',123456])assert.equal(boardingQR({...ticket,code}),undefined)
  for(const status of ['cancelled','completed','draft'])assert.equal(boardingQR({...ticket,trip:{...ticket.trip,status}}),undefined)
})

test('the scanner rejects arbitrary content, other departures, other passengers, invalid stops and stale tickets',()=>{
  const reject=(text,t=trip,selected)=>{
    const result=matchBoardingQR(text,t,selected)
    assert.ok(result.error)
    assert.equal(result.ticketId,undefined)
    assert.equal(result.code,undefined)
  }
  for(const value of [undefined,null,123456,'https://example.org',ticket.code,payload+' ',payload+'\n',
    ' '+payload,payload.replace(':1:',':2:'),payload.slice(0,-1),payload+':200'])reject(value)
  reject(payload,{...trip,id:'a'.repeat(24)})
  reject(payload,{...trip,status:'completed'})
  reject(payload,{...trip,tickets:[]})
  reject(payload,{...trip,stopIndex:1})
  reject(payload,trip,'b'.repeat(24))
  for(const status of ['boarded','missed','cancelled','completed'])reject(payload,{...trip,tickets:[{...ticket,status}]})
  for(const selected of [undefined,ticket.id])
    assert.deepEqual(matchBoardingQR(payload,trip,selected),{ticketId:ticket.id,code:ticket.code})
})

// The SVG encoder draws each dark run as a one-module-high horizontal
// rectangle. Rasterize those runs directly to exercise the decoder in Node.
test('a rendered boarding QR can be read back without a network scanner or another service',async()=>{
  const svg=renderToStaticMarkup(createElement(QRCodeSVG,{value:payload,marginSize:4,level:'M'}))
  const scale=5
  const width=Number(svg.match(/viewBox="0 0 (\d+)/)[1])*scale
  const frame={data:new Uint8ClampedArray(width*width*4).fill(255),width,height:width}
  assert.equal(await decodeTicket(frame),undefined)
  for(const [,left,top,size] of svg.matchAll(/M(\d+)[, ](\d+)\s*h(\d+)v1H\d+z/g)) {
    for(let y=0;y<scale;y++) {
      const start=((Number(top)*scale+y)*width+Number(left)*scale)*4
      for(let i=start;i<start+Number(size)*scale*4;i+=4)frame.data.fill(0,i,i+3)
    }
  }
  assert.equal(await decodeTicket(frame),payload)
})
