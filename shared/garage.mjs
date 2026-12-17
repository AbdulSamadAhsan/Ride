// Only the active vehicle goes in user.driver, the public dispatch profile.
// Other vehicles live on the same private account, without a second identity.
export const garageActions=['driverVehicles','addVehicle','switchVehicle','removeVehicle']
export const plateId=plate=>plate.normalize('NFKC').toUpperCase().replace(/[\s-]/g,'')
export const staleVehicle='Your active vehicle changed. Refresh and try again.'

export function plateTaken(data,plate,editing) {
  const id=plateId(plate)
  return data.users.some(user=>
    (user!==editing && plateId(user.driver.plate)===id) ||
    user.otherVehicles?.some(v=>plateId(v.plate)===id))
}

// Keep active verification at the original key and retain every other
// encrypted proof in user.documents so backup and staff review cover them.
const proofKey=vehicle=>'vehicle:'+plateId(vehicle.plate)
const vehicleFields=({car,plate,vehicle})=>({car,plate,vehicle})
export function vehicleList(user) {
  const describe=(vehicle,key)=>({...vehicleFields(vehicle),active:key==='vehicle',
    documentStatus:user.documents?.[key]?.status??'missing'})
  return {driver:user.driver,vehicles:[
    describe(user.driver,'vehicle'),
    ...(user.otherVehicles??[]).map(v=>describe(v,proofKey(v))),
  ]}
}

export function documentVehicle(user,key) {
  if (!key.startsWith('vehicle:')) return user.driver
  return user.otherVehicles?.find(v=>proofKey(v)===key)
}

export function parkVehicle(user,driver) {
  user.otherVehicles??=[]
  user.otherVehicles.push(vehicleFields(driver))
}

// Both operations select an existing inactive vehicle owned by this account.
// Only physically delete a retired proof after the account write succeeds.
export function selectVehicle(user,plate,remove) {
  const index=user.otherVehicles?.findIndex(v=>v.plate===plate)??-1
  if (index<0) return null
  const next=user.otherVehicles[index]
  const docs=user.documents
  const nextProof=docs?.[proofKey(next)]
  if (nextProof) delete docs[proofKey(next)]
  if (remove) {
    user.otherVehicles.splice(index,1)
    return {removed:nextProof?.id}
  }
  const previous=user.driver
  user.otherVehicles[index]=vehicleFields(previous)
  if (docs?.vehicle) {
    docs[proofKey(previous)]=docs.vehicle
    delete docs.vehicle
  }
  if (nextProof) docs.vehicle=nextProof
  user.driver={name:previous.name,...vehicleFields(next)}
  return {}
}
