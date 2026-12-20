import assert from 'node:assert/strict'
import {after,before,test} from 'node:test'
import {createElement as h} from 'react'
import {renderToStaticMarkup as render} from 'react-dom/server'
import {createServer} from 'vite'

let server,PasswordField,LegacyDriverKey,RegisterDriver
before(async()=>{
  server=await createServer({configFile:false,server:{middlewareMode:true,hmr:false,watch:null},
    logLevel:'silent',optimizeDeps:{noDiscovery:true,include:[]},oxc:{jsx:{runtime:'automatic'}}})
  ;({PasswordField}=await server.ssrLoadModule('/src/PasswordField.jsx'))
  ;({LegacyDriverKey}=await server.ssrLoadModule('/src/HistoryAccess.jsx'))
  ;({RegisterDriver}=await server.ssrLoadModule('/admin/src/RegisterDriver.jsx'))
})
after(async()=>{await server?.close()})

test('each password starts hidden and has its own labeled non-submit button',()=>{
  const html=render(h('form',null,
    h(PasswordField,{name:'newPassword',label:'New driver password'}),
    h(PasswordField,{name:'confirm',label:'Confirm driver password'}),
    h(PasswordField,{name:'password',label:'Your owner password',readOnly:true})))
  const ids=[...html.matchAll(/<input [^>]*id="([^"]+)"/g)].map(match=>match[1])
  assert.equal(new Set(ids).size,3)
  assert.equal(html.match(/type="password"/g).length,3)
  assert.equal(html.match(/<button type="button"/g).length,3)
  assert.match(html,/aria-label="Show your owner password"[^>]*disabled/)
  for(const id of ids){
    assert.ok(html.includes('for="'+id+'"'))
    assert.ok(html.includes('aria-controls="'+id+'"'))
  }
})

test('driver registration and history import preserve original password attributes',()=>{
  for(const dedicatedBus of [true,false]){
    const html=render(h(RegisterDriver,{dedicatedBus,inline:true,categories:[]}))
    assert.match(html,/aria-label="Show new password"/)
    const input=html.match(/<input [^>]*type="password"[^>]*>/)[0]
    for(const attribute of ['name="password"','autocomplete="new-password"','minlength="6"','maxlength="128"']) {
      assert.ok(input.toLowerCase().includes(attribute))
    }
  }
  const html=render(h(LegacyDriverKey))
  assert.match(html,/aria-label="Show file password"/)
  assert.match(html,/autoComplete="off"[^>]*maxLength="256"/i)
})
