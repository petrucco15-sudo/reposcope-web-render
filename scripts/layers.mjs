// Both the static ribbons and the light paths use the same cubic curves.
function curve(i, side) {
  const t = i / 49;
  const mix = (a,b) => Math.round(a + (b-a)*t);
  return side === "left"
    ? [[-30,82+i*8],[mix(95,190),mix(85,548)],[mix(236,178),mix(480,195)],[mix(472,414),mix(426,494)]]
    : [[780,460],[mix(1010,1190),mix(555,500)],[mix(1300,1100),mix(126,128)],[1470,mix(250,520)]];
}

export function layers(side) {
  const lines = Array.from({length:50}, (_,i) => {
    const [start,...points] = curve(i,side);
    return `<path d="M${start} C${points.join(" ")}"/>`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${side === "left" ? 0 : 1008} 0 432 570" preserveAspectRatio="none" fill="none">
    <defs>
      <linearGradient id="ink" gradientUnits="userSpaceOnUse" x1="0" x2="1440">
        <stop stop-color="#4f8cff" stop-opacity=".85"/><stop offset=".16" stop-color="#2877ff" stop-opacity=".56"/>
        <stop offset=".29" stop-color="#155ce8" stop-opacity="0"/><stop offset=".71" stop-color="#155ce8" stop-opacity="0"/>
        <stop offset=".85" stop-color="#2877ff" stop-opacity=".62"/><stop offset="1" stop-color="#4f8cff" stop-opacity=".88"/>
      </linearGradient>
    </defs>
    <g stroke="url(#ink)" stroke-width=".92">${lines.join('')}</g>
  </svg>`;
}

// Sample at build time so the browser only interpolates transforms and opacity.
// The container units refer to a single 432 × 570 wave, at any viewport size.
export function lightPaths() {
  return ["left","right"].flatMap(side => [10,38].map((line,index) => {
    const points = curve(line,side);
    const frames = [];
    for (let i=0; i<=40; i++) {
      const t = side === "left" ? i/40 : 1-0.8*i/40;
      const u = 1-t;
      const weights = [u*u*u,3*u*u*t,3*u*t*t,t*t*t];
      const at = axis => points.reduce((sum,p,j) => sum+p[axis]*weights[j],0);
      const x = (at(0)-(side === "left" ? 0 : 1008))/4.32;
      const y = at(1)/5.7;
      const inward = side === "left" ? x : 100-x;
      const opacity = Math.max(0, Math.min(1, inward/12, (88-inward)/32));
      frames.push(`${i*2.5}%{transform:translate3d(${x.toFixed(2)}cqw,${y.toFixed(2)}cqh,0);opacity:${opacity.toFixed(2)}}`);
    }
    return `@keyframes glint-${side}-${index}{${frames.join('')}}`;
  })).join("\n");
}
