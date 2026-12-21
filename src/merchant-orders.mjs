export const finished=o=>['delivered','completed','cancelled','declined','returned'].includes(o.status)

export function businessOrders(orders,id) {
  const active=[],history=[]
  let fulfilled=0,total=0
  for(const order of orders) {
    if(!id||order.businessId!==id)continue
    if(finished(order))history.push(order)
    else active.push(order)
    if(['delivered','completed'].includes(order.status)){
      fulfilled++
      if(order.kind!=='property')total+=order.total
    }
  }
  return {active,history,fulfilled,total}
}

export function searchOrders(orders,query) {
  const term=query.trim().replace(/^#/,'').toLowerCase()
  if(!term)return orders
  return orders.filter(o=>[o.id.slice(-8),o.name,o.reference,o.option,o.trade,...(o.items??[]).map(item=>item.name)]
    .some(value=>value?.toLowerCase().includes(term)))
}
