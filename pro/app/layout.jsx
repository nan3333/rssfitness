import { ClerkProvider } from "@clerk/nextjs";
import { ThemeProvider } from "../../src/reader-theme.jsx";
import "./styles.css";
import "../../src/reader.css";

const clerkConfigured = Boolean(
  process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY && process.env.CLERK_SECRET_KEY,
);

export const metadata = {
  title: "RSS fitness",
  icons: { icon: { url: "/icon.png", type: "image/png", sizes: "128x128" } },
  description: "A quiet RSS reader for the browser, with an optional Pro library across devices.",
};

export default function RootLayout({ children }) {
  const content = clerkConfigured ? (
    <ClerkProvider>{children}</ClerkProvider>
  ) : (
    children
  );
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: `try {
          const theme = localStorage.getItem("reader.theme");
          if (theme === "light" || theme === "dark") document.documentElement.style.colorScheme = theme;
        } catch {}` }} />
      </head>
      <body><ThemeProvider>{content}</ThemeProvider></body>
    </html>
  );
}
