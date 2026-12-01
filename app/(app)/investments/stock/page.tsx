import { Suspense } from "react";
import { StockView } from "@/components/investments/stock-view";

export const metadata = { title: "Stock · Money Manager" };

export default function StockPage() {
  return (
    <Suspense fallback={<div className="h-64 animate-pulse rounded-2xl bg-muted" aria-busy />}>
      <StockView />
    </Suspense>
  );
}
