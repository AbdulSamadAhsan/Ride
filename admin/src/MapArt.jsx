// An illustrated Islamabad street plan, rendered locally without map tile requests.
const avenues = [34,260,495,731,959,1180]
const boulevards = [197,423,650,876,1100]
const streets = [
  'M0 20H100M20 0V20M35 0V20M52 0V100M68 0V20M80 0V20M0 37H52M12 37V100M25 37V73H52M39 37V73M12 86H52M52 33H100M52 47H100M73 47V100M52 59H73M52 72H73M52 87H73M86 47V100M86 80H100',
  'M0 31H100M17 0V31M33 0V31M48 0V31M64 0V31M85 0V31M21 31V100M0 44H72V31M0 57H21M0 72H21M0 86H38V44M54 44V100M54 57H100M72 57V100M72 72H100M72 86H100M38 70H54M84 31V57',
  'M12 0V74Q12 88 24 88H100M0 20H12M12 12H100M35 0V12M74 0V12M24 12V60Q24 76 40 76H100M0 56H12M24 43H36V25H100M51 25V55H38V76M51 37H100M63 37V76M76 37V76M87 37V76M54 88V100',
  'M0 54H100M46 0V100M0 17H46M14 17V54M30 17V54M46 15H100M80 15V54M46 28H80M46 42H80M0 79H100M20 54V79M32 54V79M59 54V79M72 54V79M84 54V79M15 79V100M46 90H100',
  'M0 15H100M29 0V100M86 15V100M0 86H100M0 32H29M0 48H29M0 61H29M0 73H29M29 29H86M29 70H86M44 29V70M72 29V70M86 42H100M86 56H100M86 70H100M58 70V100M59 0V29',
  'M0 37H20Q35 37 35 21V0M0 21H35M20 0V21M0 51H25Q50 51 50 22V0M65 0V30Q65 67 30 67H0M80 0V33Q80 82 32 82H0M21 51V100M39 48L43 64M55 8H100M64 37H100M57 56L100 76M44 64L55 100M80 82V100',
]
const blocks = [
  [2,1,3,4],[5,3,0,1],[1,2,4,5],[3,5,0,3],[4,0,1,2],[0,4,2,3],[3,0,3,1],[2,3,1,4],
]
// The smaller streets split at different points in each sector.
const sectors = [-270,...avenues.slice(0,-1)].flatMap((x,i) =>
  [0,...boulevards.slice(0,-1)].map((y,j) => {
    const width = avenues[i]-x, height = boulevards[j]-y
    const splitX = width * [0.48,0.51,0.59,0.43][(i+j)%4]
    const splitY = j===1 ? [105,121,105,78,89,114][i] : j===2 ? [90,133,118,99,115,108][i] : 106
    return <g key={x+'-'+y} transform={`translate(${x} ${y})`}>
      <path d={`M${splitX} 0V${height}M0 ${splitY}H${width}`} stroke="#363a3d" strokeWidth="4.5"/>
      {blocks[(i*3+j)%blocks.length].map((kind,k)=>{
        const left = k%2 ? splitX : 0, top = k>1 ? splitY : 0
        const w = (left ? width-left : splitX)/100, h = (top ? height-top : splitY)/100
        return <g key={k} transform={`translate(${left} ${top}) scale(${w} ${h}) rotate(${90*((i+j+k)%4)} 50 50)`}>
          <use href={'#roam-block-'+kind}/>
        </g>
      })}
    </g>
  })
)

const route = 'M150 556H243Q260 556 260 539V440Q260 423 277 423H478Q495 423 495 406V292Q495 275 512 275H600'
const river = 'M988 442C895 477 854 420 791 525S668 547 633 596S598 679 511 724S477 788 391 851S319 941 276 997'
const hills = 'M-150 4L-8 93C146 163 149 56 246 95S374 148 430 108S491 22 568 104S685 162 779 104S964 146 997 97'
const trunk = avenues.map(x=>'M'+x+' 0V1100').join('') + boulevards.map(y=>'M-254 '+y+'H1180').join('')

function Sedan() {
  return <g transform="translate(370 423) rotate(90)">
    <defs>
      <linearGradient id="roam-body">
        <stop stopColor="#737980"/><stop offset=".09" stopColor="#c1c8d0"/>
        <stop offset=".21" stopColor="#fff"/><stop offset=".75" stopColor="#f9fbff"/>
        <stop offset=".92" stopColor="#c0c6ca"/><stop offset="1" stopColor="#6b7278"/>
      </linearGradient>
      <linearGradient id="roam-glass" x2=".25" y2="1">
        <stop stopColor="#101417"/><stop offset=".5" stopColor="#38414b"/><stop offset=".55" stopColor="#242c34"/><stop offset="1" stopColor="#0d1116"/>
      </linearGradient>
      <linearGradient id="roam-beams" x2="0" y2="1">
        <stop stopColor="#fff6d0" stopOpacity="0"/><stop offset="1" stopColor="#fff7cb" stopOpacity=".5"/>
      </linearGradient>
    </defs>
    <g filter="url(#roam-soft)">
      <path d="M-15 -26L-38 -90H4L-9 -26M9 -26L-4 -90H38L15 -26" fill="url(#roam-beams)"/>
      <path d="M-14 29H-8V35H-14ZM8 29H14V35H8Z" fill="#ff4328"/>
    </g>
    <rect x="-18" y="-31" width="36" height="71" rx="10" fill="#000" filter="url(#roam-soft)"/>
    <path d="M-16-21Q-16-33-10-34Q0-36 10-34Q16-33 16-21V27Q16 33 10 34Q0 35-10 34Q-16 33-16 27Z" fill="url(#roam-body)" stroke="#0a0b0d"/>
    <path d="M-9-33Q0-35 9-33L7-32H-7Z" fill="#202327"/>
    <path d="M-14-25Q-13-33-8-32L-11-28ZM14-25Q13-33 8-32L11-28Z" fill="white" stroke="#fffcc0"/>
    <path d="M-10-29L-13-16M10-29L13-16M-12 28Q0 26 12 28" fill="none" stroke="#adb5c0" strokeWidth=".8"/>
    <path d="M-14-11Q-13-18 0-18Q13-18 14-11L13 14Q13 26 9 26Q0 27-9 26Q-13 26-13 14Z" fill="url(#roam-glass)"/>
    <path d="M-14-13L-10-5H10L14-13M-14 13L-9 19L-12 25M14 13L9 19L12 25M-14 6H14" stroke="#101114" strokeWidth="1.3" fill="none"/>
    <path d="M-10-5Q0-7 10-5L9.5 18Q0 20-9.5 18Z" fill="url(#roam-body)"/>
    <path d="M-14-10Q-21-11-19-6L-14-7M14-10Q21-11 19-6L14-7" fill="#eceff2" stroke="#1c2024" strokeWidth=".7"/>
    <path d="M-15 27Q-14 33-8 33L-8 31ZM15 27Q14 33 8 33L8 31Z" fill="#ed392d"/>
    <path d="M-7 33H7" stroke="#75777b" strokeWidth=".9"/>
  </g>
}

export function MapArt() {
  return <svg aria-hidden="true" viewBox="-130 0 1000 860" preserveAspectRatio="xMidYMid slice"
    style={{position:'absolute',inset:0,width:'100%',height:'100%',pointerEvents:'none'}}>
    <defs>
      {streets.map((d,i)=><g id={'roam-block-'+i} key={i} fill="none" stroke="#2a2d30" strokeWidth="2.4">
        {i===4 && <rect x="44" y="29" width="28" height="41" fill="#1a3229" stroke="none"/>}
        {i===1 && <rect x="21" y="44" width="17" height="42" fill="#192d28" stroke="none"/>}
        <path d={d}/>
      </g>)}
      <filter id="roam-soft" x="-.5" y="-.5" width="2" height="2"><feGaussianBlur stdDeviation="4"/></filter>
      <linearGradient id="roam-shade" x2="0" y2="1">
        <stop stopColor="#080a0c" stopOpacity=".85"/><stop offset=".23" stopColor="#080a0c" stopOpacity="0"/>
        <stop offset=".73" stopColor="#080a0c" stopOpacity="0"/><stop offset="1" stopColor="#080a0c" stopOpacity=".89"/>
      </linearGradient>
    </defs>
    <path d="M-130 0H870V860H-130Z" fill="#181a1d"/>
    <g transform="rotate(-28 370 430)">
      {sectors}
      <g fill="none">
        <path d={river} stroke="#152b24" strokeWidth="65"/>
        <path d={river} stroke="#16232a" strokeWidth="17"/>
        <path d={river} stroke="#203745" strokeWidth="11"/>
        <path d="M-200 504Q60 494 147 625T313 744T547 938L740 1060M208 1051Q320 873 442 871T755 764" stroke="#31353a" strokeWidth="6"/>
        <path d={trunk} stroke="#101316" strokeWidth="16"/>
        <path d={trunk} stroke="#414449" strokeWidth="11"/>
        <path d={trunk} stroke="#1c2024" strokeWidth="2"/>
        {[34,260,495,731].map(x=>[197,423,650].map(y=><g key={x+'-'+y} transform={`translate(${x} ${y})`}>
          <path d="M-33-4Q-4-4-4-33M4-33Q4-4 33-4M33 4Q4 4 4 33M-4 33Q-4 4-33 4" stroke="#414449" strokeWidth="4"/>
          <path d="M-15 0H15" stroke="#414449" strokeWidth="11"/>
          <path d="M-15 0H15" stroke="#1c2024" strokeWidth="2"/>
        </g>))}
        <path d={hills+' V-220H-150Z'} fill="#12241f"/>
        {[0,-14,-25,-38,-58,-78,-95,-119,-136,-146].map((offset,i)=><path key={i} d={hills}
          transform={`translate(${i*7} ${offset})`} stroke="#21342f" strokeWidth="1.5"/>)}
        <path d={hills} stroke="#353b3d" strokeWidth="5"/>
      </g>
      <g fontSize="13" fill="#909698" fontWeight="500" letterSpacing=".4" textAnchor="middle" stroke="#181a1d" strokeWidth="4" paintOrder="stroke">
        <text x="137" y="409">Jinnah Avenue</text>
        <text x="361" y="636">Srinagar Highway</text>
        <text x="501" y="183">Margalla Road</text>
        <text transform="translate(246 305) rotate(-90)">Faisal Avenue</text>
        <text transform="translate(481 531) rotate(-90)">7th Avenue</text>
      </g>
    </g>
    <g textAnchor="middle" fill="#8c9399" fontSize="18" fontWeight="650" letterSpacing="2" stroke="#181a1d" strokeWidth="5" paintOrder="stroke">
      <text x="120" y="390">F-8</text>
      <text x="319" y="309">F-7</text>
      <text x="573" y="237">F-6</text>
      <text x="175" y="573">G-8</text>
      <text x="404" y="540">G-7</text>
      <text x="615" y="425">G-6</text>
      <text x="568" y="704">H-7</text>
      <text x="295" y="766">H-8</text>
    </g>
    <path d="M-130 0H870V860H-130Z" fill="url(#roam-shade)"/>
    <g transform="rotate(-28 370 430)">
      <g fill="none" strokeLinecap="round">
        <path d={route} stroke="#121110" strokeWidth="12"/>
        <path d={route} stroke="#ffb605" strokeOpacity=".34" strokeWidth="12" filter="url(#roam-soft)"/>
        <path d={route} stroke="#ffc52c" strokeWidth="7.5"/>
      </g>
      <Sedan/>
      <g transform="translate(150 556)">
        <circle r="33" fill="#ffc52c" fillOpacity=".13" stroke="#ffd768" strokeOpacity=".3"/>
        <circle r="24" fill="#ffc52c" fillOpacity=".24"/>
        <circle r="15" fill="white" stroke="#181a1d" strokeWidth="2"/>
        <circle r="6" fill="#141619"/>
      </g>
      <g transform="translate(600 275) rotate(28)">
        <ellipse cy="2" rx="19" ry="7" fill="#070807" filter="url(#roam-soft)"/>
        <ellipse rx="10" ry="4" stroke="#ffc52c" strokeWidth="2.5" fill="#141619"/>
        <path d="M0 0C-5-7-21-23-21-36A21 21 0 0 1 21-36C21-23 5-7 0 0Z" fill="#ffc52c" stroke="#141619" strokeWidth="2"/>
        <circle cy="-36" r="8" fill="#141619"/>
      </g>
    </g>
  </svg>
}
