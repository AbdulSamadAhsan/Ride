import { stamp } from './model.js'
import { percentage } from './insights.js'

export const hourBands=['00–04','04–08','08–12','12–16','16–20','20–24']
export const profitNote='Commission less promotions and entered costs. Actual profit also depends on operating costs, refunds and taxes.'

// Only export aggregate measurements. Never flatten individual records into a spreadsheet.
export function summaryRows({start,now,finance,drivers,forecast,requests,cancelled,heatmap,flags},costs) {
  const pkr=cents=>cents/100
  return [
    ['Roam Pakistan','Fleet insights'],
    ['Period start',stamp(start)],['Period end',stamp(now)],
    ['Metric','Value','Unit'],
    ['Ride requests',requests,'Bookings'],
    ['Cancelled bookings',cancelled,'Bookings'],
    ['Bookings accepted at least once',drivers.assigned,'Bookings'],
    ['Booking acceptance share',percentage(drivers.assigned,requests)??'Unavailable','Percent'],
    ['Accepted assignments',drivers.accepted,'Assignments'],
    ['Driver cancellations',drivers.cancellations,'Assignments'],
    ['Driver cancellation rate',percentage(drivers.cancellations,drivers.accepted)??'Unavailable','Percent'],
    ['Paid rides',finance.count,'Rides'],
    ['Fares collected',pkr(finance.fares),'PKR'],
    ['Driver net earnings',pkr(finance.driverNet),'PKR'],
    ['Driver commission',pkr(finance.driverFees),'PKR'],
    ['Rider commission',pkr(finance.riderFees),'PKR'],
    ['Commission revenue',pkr(finance.revenue),'PKR'],
    ['Promotions',pkr(finance.discounts),'PKR'],
    ['Entered costs',pkr(costs),'PKR'],
    ['Estimated profit',pkr(finance.revenue-finance.discounts-costs),'PKR'],
    [profitNote],
    ['Next hour begins',stamp(forecast.next)],
    ['Comparable hours',forecast.samples.length,'Prior weeks'],
    ['Estimated requests',forecast.expected===null?'Insufficient history':Math.round(forecast.expected*10)/10,'Bookings'],
    ['Review signals only','Count'],
    ['Riders with 3 or more cancellations',flags.riders.length],
    ['Drivers with 3 or more cancellations',flags.drivers.length],
    ['Repeated payment references',flags.duplicates.length],
    ['Pickup area',...hourBands,'Total'],
    ...heatmap.rows.map(row=>[row.area,...row.counts,row.total]),
  ]
}

function safeText(value) {
  const text=String(value).normalize('NFKC').replace(/[\p{Cc}\p{Cf}]/gu,' ').trim()
  return /^[=+@-]/.test(text)?"'"+text:text
}

export function csvFile(rows) {
  return '\uFEFF'+rows.map(row=>row.map(value=>typeof value==='number'?value:
    '"'+safeText(value).replaceAll('"','""')+'"').join(',')).join('\r\n')+'\r\n'
}

// Excel's XML Spreadsheet format uses explicitly typed cells and no formulas.
export function excelFile(rows) {
  const escape=text=>safeText(text).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
  const cell=value=>typeof value==='number'?'<Cell><Data ss:Type="Number">'+value+'</Data></Cell>':
    '<Cell><Data ss:Type="String">'+escape(value)+'</Data></Cell>'
  return '<?xml version="1.0" encoding="UTF-8"?><?mso-application progid="Excel.Sheet"?>'+
    '<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">'+
    '<Worksheet ss:Name="Fleet insights"><Table><Column ss:Width="230"/><Column ss:Width="170"/><Column ss:Width="95" ss:Span="5"/>'+
    rows.map(row=>'<Row>'+row.map(cell).join('')+'</Row>').join('')+'</Table></Worksheet></Workbook>'
}

export function exportReport(report,costs,excel) {
  const rows=summaryRows(report,costs)
  const blob=new Blob([excel?excelFile(rows):csvFile(rows)],{type:excel?'application/xml;charset=utf-8':'text/csv;charset=utf-8'})
  const link=document.createElement('a')
  link.href=URL.createObjectURL(blob)
  link.download='roam-insights-'+new Date(report.start+5*3600000).toISOString().slice(0,10)+(excel?'.xml':'.csv')
  link.click()
  setTimeout(()=>URL.revokeObjectURL(link.href),1000)
}
