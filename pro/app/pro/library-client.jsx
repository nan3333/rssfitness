"use client";

import { useEffect, useMemo } from "react";
import Link from "next/link";
import { useAuth } from "@clerk/nextjs";
import { useRouter } from "next/navigation";
import { ReaderApp } from "../../../src/reader-app.jsx";
import { AuthControls } from "./auth-controls.jsx";
import { ExtensionConnect } from "./extension-connect.jsx";
import { webHost } from "./web-host.js";

export default function ReaderClient() {
  const { userId, isLoaded } = useAuth();
  const router = useRouter();
  useEffect(() => {
    if (isLoaded && !userId) router.refresh();
  }, [isLoaded, userId, router]);
  const host = useMemo(() => webHost(), [userId]);
  if (!isLoaded || !userId)
    return <div role="status">Checking your account…</div>;
  return (
    <ReaderApp
      key={userId}
      host={host}
      account={<AuthControls />}
      notice={<ExtensionConnect />}
      extras={{
        empty: (
          <p>
            Already use the free extension? Open it in the browser with your
            feeds and select the account icon to connect. If you’re already
            connected, choose <strong>Import local library</strong> from that menu.
          </p>
        ),
        account: (
          <>
            <h3>RSS fitness Pro</h3>
            <Link href="/pro/account">Account and billing</Link>
          </>
        ),
      }}
    />
  );
}
