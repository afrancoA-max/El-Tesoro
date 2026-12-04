import { Metadata } from "next";
import { SITE_NAME } from "@/lib/site";
import { QuoteRequestView } from "./QuoteRequestView";

export const metadata: Metadata = {
  title: `Solicitar cotización | ${SITE_NAME}`,
  robots: { index: false, follow: true },
};

export default function QuoteRequestPage() {
  return <QuoteRequestView />;
}
