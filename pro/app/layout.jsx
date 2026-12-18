import { ThemeProvider } from "../../src/reader-theme.jsx";
import "./styles.css";
import "../../src/reader.css";

export const metadata = {
  title: "RSS fitness",
  icons: { icon: { url: "/icon.png", type: "image/png", sizes: "128x128" } },
  description: "A quiet RSS reader for the browser, with an optional Pro library across devices.",
};

export default function RootLayout({ children }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: `try {
          const theme = localStorage.getItem("reader.theme");
          if (theme === "light" || theme === "dark") document.documentElement.style.colorScheme = theme;
        } catch {}` }} />
      </head>
      <body><ThemeProvider>{children}</ThemeProvider></body>
    </html>
  );
}
