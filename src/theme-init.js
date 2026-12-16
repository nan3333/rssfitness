// Apply the saved choice before React mounts.
try {
  const theme = localStorage.getItem("reader.theme");
  document.documentElement.style.colorScheme =
    theme === "light" || theme === "dark" ? theme : "light dark";
} catch {
  document.documentElement.style.colorScheme = "light dark";
}
