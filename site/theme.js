// Set the color scheme before the stylesheet paints the first frame.
(() => {
  const system = matchMedia("(prefers-color-scheme: dark)");
  const key = "reader.theme";
  let choice = "system";
  function apply(value) {
    choice = ["dark", "light"].includes(value) ? value : "system";
    const dark = choice === "system" ? system.matches : choice === "dark";
    const scheme = dark ? "dark" : "light";
    document.documentElement.style.colorScheme = scheme;
    if (document.body) document.body.style.colorScheme = scheme;
    document.querySelector(".readerApp")?.style.setProperty("color-scheme", scheme);
    const toggle = document.getElementById("themeToggle");
    if (!toggle) return;
    document.getElementById("theme").value = choice;
    toggle.title = dark ? "Switch to light mode" : "Switch to dark mode";
    toggle.setAttribute("aria-label", toggle.title);
    const ns = "http://www.w3.org/2000/svg";
    function shape(tag, attrs) {
      const node = document.createElementNS(ns, tag);
      for (const [key, value] of Object.entries(attrs))
        node.setAttribute(key, value);
      return node;
    }
    const svg = shape("svg", {
      "aria-hidden": "true",
      viewBox: "0 0 24 24",
      width: 18,
      height: 18,
      fill: "none",
      stroke: "currentColor",
      "stroke-width": 1.8,
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
    });
    if (dark) svg.append(shape("circle", { cx: 12, cy: 12, r: 4 }));
    svg.append(
      shape("path", {
        d: dark
          ? "M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"
          : "M21 13A9 9 0 0 1 11 3a9 9 0 1 0 10 10Z",
      }),
    );
    toggle.replaceChildren(svg);
  }
  function save(value) {
    apply(value);
    try {
      localStorage.setItem(key, choice);
    } catch {
      /* Private windows may disable storage. */
    }
  }
  try {
    apply(localStorage.getItem(key));
  } catch {
    apply("system");
  }
  system.addEventListener("change", () => {
    if (choice === "system") apply(choice);
  });
  window.addEventListener("storage", (e) => {
    if (e.key === key || e.key === null) apply(e.newValue);
  });
  document.addEventListener("DOMContentLoaded", () => {
    apply(choice);
    document.getElementById("themeToggle").onclick = () =>
      save(
        document.documentElement.style.colorScheme === "dark"
          ? "light"
          : "dark",
      );
    document.getElementById("theme").onchange = (e) => save(e.target.value);
  });
})();
