// Isometric view of a branch above a grid of contributions.
export function layers() {
  let grid='', blocks=''
  for(let i=0;i<17;i++) {
    grid+='<path d="M'+i*20+' 0v320M0 '+i*20+'h320"/>'
    for(let j=0;j<16;j++) {
      const t=Math.sin(i*54+j*237)*159.5%1
      if(t<.2) continue
      blocks+='<rect x="'+(i*20+2)+'" y="'+(j*20+2)+'" width="16" height="16" rx="2" opacity="'+t.toFixed(2)+'"/>'
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 480" fill="none">
  <defs>
   <linearGradient id="glass" x2=".95" y2="1"><stop stop-color="#11463f"/><stop offset=".5" stop-color="#0b302d"/><stop offset="1" stop-color="#1b6658"/></linearGradient>
   <linearGradient id="rim"><stop stop-color="#36bb9e"/><stop offset=".48" stop-color="#a1ffda"/><stop offset="1" stop-color="#227f73"/></linearGradient>
   <filter id="blur" x="-.5" y="-.5" width="2" height="2"><feGaussianBlur stdDeviation="7"/></filter>
   <rect id="sheet" width="320" height="320" rx="22"/>
   <g id="mesh" stroke="#6fffd1" stroke-width=".7" opacity=".23">${grid}</g>
   <g id="pixels" fill="#52eebd">${blocks}</g>
   <g id="layer"><use href="#sheet" fill="url(#glass)" stroke="url(#rim)" stroke-width="2"/><use href="#mesh"/></g>
   <g id="fork" stroke="#a1ffda" stroke-width="12" stroke-linecap="round">
    <path d="M103 65V252M103 222C103 119 224 207 224 84"/>
    <g fill="#0c3532"><circle cx="103" cy="65" r="20"/><circle cx="103" cy="250" r="20"/><circle cx="224" cy="79" r="20"/></g>
   </g>
  </defs>
  <g stroke="#499e8b" opacity=".5" stroke-dasharray="3 6"><path d="M0 192 430 422M600 192 170 422M0 297 442 61M600 297 158 61M60 155v172M540 155v172M300 298v145"/></g>
  <g transform="translate(300 181) matrix(.75 .395 -.75 .395 0 0)"><use href="#layer" opacity=".52"/><use href="#pixels" opacity=".65"/></g>
  <g transform="translate(300 114) matrix(.75 .395 -.75 .395 0 0)">
   <use href="#layer" opacity=".85"/><use href="#pixels"/><use href="#pixels" filter="url(#blur)" opacity=".55"/>
  </g>
  <g transform="translate(300 44) matrix(.75 .395 -.75 .395 0 0)">
   <use href="#sheet" y="11" fill="#2c977b" stroke="#56deb5" opacity=".7"/>
   <use href="#layer" opacity=".96"/>
   <use href="#fork" filter="url(#blur)" opacity=".7"/><use href="#fork"/>
  </g>
  <path d="M42 77h14m-7-7v14M534 382h14m-7-7v14M520 58h14m-7-7v14M100 385h14m-7-7v14" stroke="#6fceb4"/>
  </svg>`
}
