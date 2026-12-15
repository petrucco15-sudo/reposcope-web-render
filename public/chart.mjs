export const dayMs = 86400000;
const dayLabel = new Intl.DateTimeFormat("ru", { day: "numeric", month: "short", timeZone: "UTC" });
export function plot(chart, counts, end) {
  function textNode(tag, text) {
    const node = document.createElement(tag);
    node.textContent = text;
    return node;
  }
  function draw(days) {
    const values = counts.slice(-days);
    const max = Math.max(1, ...values);
    const points = values.map((value, i) => [400 * i / (days - 1), 106 - 96 * value / max]);
    let line = "M0 " + points[0][1];
    // Horizontal tangents preserve the observed peaks without overshooting zero.
    for (let i = 1; i < days; i++) {
      const [x,y] = points[i];
      const [prevX,prevY] = points[i-1];
      const mid = (x + prevX) / 2;
      line += ` C${mid} ${prevY} ${mid} ${y} ${x} ${y}`;
    }
    chart.querySelector(".line").setAttribute("d", line);
    chart.querySelector(".area").setAttribute("d", line + " V112 H0 Z");
    const dates = values.map((_, i) => dayLabel.format(end - (days - i - 1) * dayMs));
    chart.querySelector("svg").setAttribute("aria-label", values.map((v,i) => dates[i] + " — " + v).join(", "));
    chart.querySelector(".axis").replaceChildren(...[0, .33, .67, 1].map(f => textNode("span", dates[Math.round(f * (days-1))])));
    const slider = chart.querySelector("input");
    const tooltip = chart.querySelector(".day-value");
    slider.max = days - 1;
    slider.value = days - 1;
    function inspectDay() {
      const index = Number(slider.value);
      tooltip.textContent = dates[index] + " · " + values[index];
      slider.setAttribute("aria-valuetext", tooltip.textContent);
      tooltip.style.setProperty("--day", (index / (days - 1) * 100) + "%");
    }
    slider.oninput = inspectDay;
    slider.onpointermove = event => {
      if (event.pointerType !== "mouse" || event.buttons) return;
      slider.value = Math.round(event.offsetX / slider.clientWidth * (days - 1));
      inspectDay();
    };
    inspectDay();
    const heading = chart.querySelector("h3");
    heading.replaceChildren("Коммиты ", textNode("span", values.reduce((a,b) => a+b, 0).toLocaleString("ru")));
    chart.querySelectorAll("button").forEach(control => {
      control.setAttribute("aria-pressed", Number(control.dataset.days) === days);
      control.onclick = () => draw(Number(control.dataset.days));
    });
  }
  draw(21);
}
