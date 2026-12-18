export const dayMs = 86400000;
const dayLabel = new Intl.DateTimeFormat("ru", { day: "numeric", month: "short", timeZone: "UTC" });
export function plot(chart, counts, end) {
  function textNode(tag, text) {
    const node = document.createElement(tag);
    node.textContent = text;
    return node;
  }
  function svgMarker(svg, selector, tag, className) {
    let node = svg.querySelector?.(selector);
    if (!node && typeof document.createElementNS === "function") {
      node = document.createElementNS("http://www.w3.org/2000/svg", tag);
      node.setAttribute("class", className);
      svg.append?.(node);
    }
    return node ?? null;
  }
  function draw(days) {
    const safeDays = Math.max(2, Number(days) || 21);
    const slice = (Array.isArray(counts) ? counts : []).slice(-safeDays);
    const values = slice.length < safeDays ? [...Array(safeDays - slice.length).fill(0), ...slice] : slice;
    const max = Math.max(1, ...values);
    const span = safeDays - 1;
    const points = values.map((value, i) => [400 * i / span, 106 - 96 * value / max]);
    let line = "M0 " + points[0][1];
    // Horizontal tangents preserve the observed peaks without overshooting zero.
    for (let i = 1; i < safeDays; i++) {
      const [x,y] = points[i];
      const [prevX,prevY] = points[i-1];
      const mid = (x + prevX) / 2;
      line += ` C${mid} ${prevY} ${mid} ${y} ${x} ${y}`;
    }
    const svg = chart.querySelector("svg");
    chart.querySelector(".line").setAttribute("d", line);
    chart.querySelector(".area").setAttribute("d", line + " V112 H0 Z");
    const cursor = typeof document.createElementNS === "function" ? svgMarker(svg, ".plot-cursor", "line", "plot-cursor") : null;
    const dot = typeof document.createElementNS === "function" ? svgMarker(svg, ".plot-dot", "circle", "plot-dot") : null;
    const dates = values.map((_, i) => dayLabel.format(end - (span - i) * dayMs));
    svg.setAttribute("aria-label", values.map((v,i) => dates[i] + " — " + v).join(", "));
    chart.querySelector(".axis").replaceChildren(...[0, .33, .67, 1].map(f => textNode("span", dates[Math.round(f * span)])));
    const slider = chart.querySelector("input");
    const tooltip = chart.querySelector(".day-value");
    slider.max = span;
    slider.value = span;
    function inspectDay() {
      const index = Math.max(0, Math.min(span, Number(slider.value) || 0));
      tooltip.textContent = dates[index] + " · " + values[index];
      slider.setAttribute("aria-valuetext", tooltip.textContent);
      tooltip.style.setProperty("--day", (index / span * 100) + "%");
      const [px, py] = points[index];
      if (cursor) {
        cursor.setAttribute("x1", px);
        cursor.setAttribute("x2", px);
        cursor.setAttribute("y1", 10);
        cursor.setAttribute("y2", 106);
      }
      if (dot) {
        dot.setAttribute("cx", px);
        dot.setAttribute("cy", py);
        dot.setAttribute("r", 3.5);
      }
    }
    slider.oninput = inspectDay;
    slider.onpointermove = event => {
      if (event.pointerType !== "mouse" || event.buttons || !slider.clientWidth) return;
      const ratio = Math.max(0, Math.min(1, event.offsetX / slider.clientWidth));
      slider.value = Math.round(ratio * span);
      inspectDay();
    };
    inspectDay();
    const heading = chart.querySelector("h3");
    heading.replaceChildren("Коммиты ", textNode("span", values.reduce((a,b) => a+b, 0).toLocaleString("ru")));
    chart.querySelectorAll("button").forEach(control => {
      control.setAttribute("aria-pressed", Number(control.dataset.days) === safeDays);
      control.onclick = () => draw(Number(control.dataset.days));
    });
  }
  draw(21);
}
