import Link from "next/link";
import PreviewReader from "./preview-reader.jsx";

export default function PreviewPage() {
  return <main className="shell">
    <header className="masthead"><Link className="brand" href="/pro">RSS fitness <span className="muted">Pro preview</span></Link><Link href="/pro">Back</Link></header>
    <PreviewReader />
  </main>;
}
