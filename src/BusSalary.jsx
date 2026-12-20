import { useState } from 'react'
import { Banknote, CircleCheck } from 'lucide-react'
import { money } from './Earnings.jsx'
import { currentLanguage } from './language.mjs'
import { dateStamp, pakistanFormat } from './time.js'
import './bus-salary.css'

const monthFormat=pakistanFormat({month:'long',year:'numeric'})
const month=period=>monthFormat.format(new Date(period+'-01T00:00:00+05:00'))

export function BusSalary({pay,requested,error}) {
  const [period,setPeriod]=useState('')
  const [limit,setLimit]=useState(8)
  const text=(en,ur)=>currentLanguage()==='ur'?ur:en
  if(!requested)return error?null:<p role="status">{text('Loading salary…','تنخواہ لوڈ ہو رہی ہے…')}</p>
  if(!pay)return <div className="bd-empty">
    <Banknote size={30} aria-hidden/>
    <h3>{text('No salary set yet','ابھی تنخواہ مقرر نہیں ہوئی')}</h3>
    <p>{text('Your salary and payments will appear here when the fleet admin sets up your pay.',
      'منتظم کے تنخواہ مقرر کرنے کے بعد آپ کو یہاں تنخواہ اور ادائیگیاں نظر آئیں گی۔')}</p>
  </div>
  if(!pay.history || !pay.payments)return <p role="alert">{text('Refresh to load your salary history.', 'ادائیگیوں کی تفصیل دیکھنے کے لیے ریفریش کریں۔')}</p>
  const periods=[pay,...pay.history]
  const row=periods.find(p=>p.period===period)??pay
  const paid=row.paidCents>0
  const status=paid?(row.dueCents?text('Partly paid','جزوی ادائیگی'):text('Paid in full','مکمل ادائیگی')):
    row.dueCents?text('Unpaid','غیر ادا شدہ'):text('No earnings','کوئی آمدنی نہیں')
  return <section className="bd-salary" aria-label={text('Bus salary','بس کی تنخواہ')}>
    <label>{text('Pay month','تنخواہ کا مہینہ')}
      <select value={row.period} onChange={e=>setPeriod(e.target.value)}>
        {periods.map(p=><option key={p.period} value={p.period}>{month(p.period)}</option>)}
      </select>
    </label>
    <div className="bd-statement">
      <div className="bd-row"><span>{text('Paid by admin','منتظم کی ادائیگی')}</span>
        <span className="bd-pay-status" data-paid={paid&&!row.dueCents}>{status}</span>
      </div>
      <strong dir="ltr" aria-live="polite">{money(row.paidCents)}</strong>
      <dl>
        <div><dt>{text('Monthly salary','ماہانہ تنخواہ')}</dt><dd dir="ltr">{money(row.salaryCents)}</dd></div>
        <div><dt>{text('Commission earned','کمیشن')}</dt><dd dir="ltr">{money(row.commissionCents)}</dd></div>
        <div><dt>{text('Total earned','کل آمدنی')}</dt><dd dir="ltr">{money(row.salaryCents+row.commissionCents)}</dd></div>
        <div><dt>{text('Still due for this month','اس مہینے کی بقایا رقم')}</dt><dd dir="ltr">{money(row.dueCents)}</dd></div>
      </dl>
    </div>
    <div className="bd-row"><span>{text('Total due across all months','تمام مہینوں کی بقایا رقم')}</span>
      <b dir="ltr">{money(pay.dueCents+pay.priorDueCents)}</b>
    </div>
    <div className="bd-salary-log">
      <h3>{text('Payment history','ادائیگیوں کی تفصیل')}</h3>
      <p>{pay.payments.length?text('All months, with dates recorded by the admin.','تمام مہینوں کی ادائیگیاں اور اندراج کی تاریخ۔'):
        text('The admin hasn’t recorded a payment yet.','ابھی کوئی ادائیگی درج نہیں ہوئی۔')}</p>
      <ol>
        {pay.payments.slice(0,limit).map(({period,at,amountCents},i)=>
          <li key={at+'-'+i}>
            <div className="bd-row">
              <span><CircleCheck size={16} aria-hidden/>{month(period)}</span><b dir="ltr">{money(amountCents)}</b>
            </div>
            <time dateTime={new Date(at).toISOString()}>{dateStamp(at)}</time>
          </li>)}
      </ol>
      {pay.payments.length>limit&&<button type="button" className="secondary" onClick={()=>setLimit(limit+8)}>
        {text('Show older payments','پچھلی ادائیگیاں دیکھیں')}</button>}
    </div>
  </section>
}
