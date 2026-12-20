import { ThemeProvider } from "../../src/reader-theme.jsx";
import { headers } from "next/headers";
import "./styles.css";
import "../../src/reader.css";

export const metadata = {
  title: "RSS fitness",
  icons: { icon: { url: "/icon.png", type: "image/png", sizes: "128x128" } },
  description: "A quiet RSS reader for the browser, with an optional Pro library across devices.",
};

export default async function RootLayout({ children }) {
  const nonce = (await headers()).get("x-nonce") || undefined;
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: `try {
          const theme = localStorage.getItem("reader.theme");
          if (theme === "light" || theme === "dark") document.documentElement.style.colorScheme = theme;
        } catch {}` }} />
      </head>
      <body><ThemeProvider>{children}</ThemeProvider></body>
    </html>
  );
}
