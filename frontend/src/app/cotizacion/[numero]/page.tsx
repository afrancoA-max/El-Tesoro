import { Metadata } from "next";
import { Suspense } from "react";
import { SITE_NAME } from "@/lib/site";
import { PublicQuoteView } from "./PublicQuoteView";

export const metadata: Metadata = {
  title: `Tu cotización | ${SITE_NAME}`,
  robots: { index: false, follow: false },
};

export default async function PublicQuotePage({ params }: { params: Promise<{ numero: string }> }) {
  const { numero } = await params;
  return (
    <Suspense fallback={null}>
      <PublicQuoteView numero={decodeURIComponent(numero)} />
    </Suspense>
  );
}
