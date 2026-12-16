// Keep hosted checkout and authentication aligned with the landing page palette.
const orange = "#c83a12";
const cream = "#fffaf6";
const ink = "#241d1b";

export const checkoutBranding = {
  display_name: "RSS fitness Pro",
  background_color: cream,
  button_color: orange,
  border_style: "rounded",
  // Stripe needs a public URL even when the preview is behind Vercel sign-in.
  icon: { type: "url", url: "https://rss.fitness/icon.png" },
};

export function clerkAppearance(dark) {
  const foreground = dark ? "#f9ede7" : ink;
  const accent = dark ? "#ff885c" : orange;
  return {
    options: { logoImageUrl: "/icon.png", logoPlacement: "inside" },
    variables: {
      colorPrimary: accent,
      colorPrimaryForeground: dark ? ink : "#ffffff",
      colorBackground: dark ? "#211b18" : cream,
      colorForeground: foreground,
      colorNeutral: foreground,
      colorMuted: dark ? "#392a23" : "#fff0e5",
      colorMutedForeground: dark ? "#d4c1b9" : "#65534b",
      colorBorder: dark ? "#493833" : "#eadfd8",
      colorInput: dark ? "#191615" : "#ffffff",
      colorInputForeground: foreground,
      colorRing: accent,
      fontFamily: '"Segoe UI", system-ui, sans-serif',
      borderRadius: "0.5rem",
    },
    elements: {
      logoImage: { width: "42px", height: "42px" },
      formButtonPrimary: { backgroundImage: "none", boxShadow: "none" },
    },
  };
}
