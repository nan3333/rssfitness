import { createElement as h } from "react";

// Both readers mount this header. Each host supplies its account actions.
export function ReaderHeader({
  icon, home, pro = false, sidebarOpen = false, busy = false,
  readOnly, onMenu, onSubscribe, onRefresh, onSettings, theme, account,
}) {
  return h("header", { className: "readerHeader" },
    h("button", {
      id: "menu", "aria-label": "Toggle sidebar", "aria-controls": "sidebar",
      "aria-expanded": sidebarOpen, onClick: onMenu,
    }, "☰"),
    h(home ? "a" : "span", { className: "brand", href: home },
      h("img", { src: icon, alt: "", loading: "lazy" }),
      h("span", null, "RSS fitness", h("span", { className: "proSuffix" }, pro ? " Pro" : null)),
    ),
    !readOnly && h("button", { id: "add", className: "primary", onClick: onSubscribe }, "＋ Subscribe"),
    h("span", { className: "space" }),
    !readOnly && h("button", { id: "refresh", disabled: busy, onClick: onRefresh }, "↻ Refresh"),
    theme ?? h("button", { id: "themeToggle", "aria-label": "Toggle theme" }),
    !readOnly && h("button", { id: "settings", onClick: onSettings }, "Settings"),
    account,
  );
}

export function ReaderAccount({
  connected = false, avatar, name, open = false, onToggle, children,
}) {
  return h("div", { className: "accountControl" },
    h("button", {
      id: "proAccount", className: connected ? "accountButton proConnected" : "accountButton",
      "aria-label": connected ? "Open account menu" : "Connect to your Pro account",
      title: connected ? "Manage your Pro account" : "Connect this extension to your Pro account",
      "aria-haspopup": "menu", "aria-expanded": open, "aria-controls": "proMenu", onClick: onToggle,
    },
      h("img", { id: "proAvatar", alt: "", src: avatar || undefined, hidden: !avatar }),
      h("svg", {
        "aria-hidden": true, viewBox: "0 0 24 24", width: 19, height: 19,
        fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round",
      }, h("circle", { cx: 12, cy: 8, r: 3.4 }), h("path", { d: "M5.5 20a6.5 6.5 0 0 1 13 0" })),
    ),
    h("div", { id: "proMenu", className: "accountMenu", role: "menu", hidden: !open },
      h("p", { className: "accountMenuStatus" }, name || "Pro account connected"),
      children,
    ),
  );
}
