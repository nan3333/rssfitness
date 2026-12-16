"use client";

import { createContext, useContext, useLayoutEffect, useState } from "react";

const Theme = createContext(null);
const key = "reader.theme";
const normalize = (value) =>
  ["light", "dark"].includes(value) ? value : "system";

export function ThemeProvider({ children }) {
  const [choice, setChoice] = useState("system");
  const [systemDark, setSystemDark] = useState(false);
  const dark = choice === "system" ? systemDark : choice === "dark";

  useLayoutEffect(() => {
    const system = matchMedia("(prefers-color-scheme: dark)");
    const update = () => setSystemDark(system.matches);
    const sync = (event) => {
      if (event.key === key || event.key === null)
        setChoice(normalize(event.newValue));
    };
    try {
      setChoice(normalize(localStorage.getItem(key)));
    } catch {}
    update();
    system.addEventListener("change", update);
    window.addEventListener("storage", sync);
    return () => {
      system.removeEventListener("change", update);
      window.removeEventListener("storage", sync);
    };
  }, []);

  useLayoutEffect(() => {
    document.documentElement.style.colorScheme = dark ? "dark" : "light";
  }, [dark]);

  function save(value) {
    setChoice(value);
    try {
      localStorage.setItem(key, value);
    } catch {}
  }

  return (
    <Theme.Provider value={{ choice, dark, save }}>{children}</Theme.Provider>
  );
}

export function useReaderDarkMode() {
  return useContext(Theme).dark;
}

export function ThemeToggle() {
  const { dark, save } = useContext(Theme);
  const label = dark ? "Switch to light mode" : "Switch to dark mode";
  return (
    <button
      id="themeToggle"
      aria-label={label}
      title={label}
      onClick={() => save(dark ? "light" : "dark")}
    >
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        width="18"
        height="18"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {dark && <circle cx="12" cy="12" r="4" />}
        <path
          d={
            dark
              ? "M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"
              : "M21 13A9 9 0 0 1 11 3a9 9 0 1 0 10 10Z"
          }
        />
      </svg>
    </button>
  );
}

export function ThemeSelect() {
  const { choice, save } = useContext(Theme);
  return (
    <label>
      Theme{" "}
      <select
        id="theme"
        value={choice}
        onChange={(event) => save(event.target.value)}
      >
        <option value="system">System</option>
        <option value="light">Light</option>
        <option value="dark">Dark</option>
      </select>
    </label>
  );
}
