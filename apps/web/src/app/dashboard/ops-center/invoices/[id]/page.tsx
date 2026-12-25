import type { Metadata } from "next";
import { InvoiceEditor } from "@/components/financial/invoice-editor";
import { api, type Id } from "@/lib/convex-api";
import { fetchAuthQueryOrNull } from "@/lib/auth-server";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  const data = await fetchAuthQueryOrNull(api.invoices.get, { id: id as Id<"invoices"> });
  const number = data?.invoice.invoiceNumber?.trim();
  return { title: number ? `Invoice ${number}` : "Invoice" };
}

export default async function InvoiceEditPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ prefill?: string }>;
}) {
  const { id } = await params;
  const { prefill } = await searchParams;
  return <InvoiceEditor invoiceId={id as Id<"invoices">} savePrefill={prefill === "1"} />;
}
