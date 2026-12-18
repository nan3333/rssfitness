import DemoReader from "./demo-reader.jsx";
import "./demo.css";

export const metadata = {
  title: "Reader demo · RSS fitness",
  description:
    "Browse a read-only sample library with illustrated articles, music and video.",
};

export default function DemoPage() {
  return <DemoReader />;
}
