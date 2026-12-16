export const assets = [
  "index.html",
  "privacy.html",
  "style.css",
  "theme.js",
  "demo.js",
  "icon.png",
  ...["chrome", "edge", "firefox", "safari"].map(
    (name) => "browsers/" + name + ".png",
  ),
];
