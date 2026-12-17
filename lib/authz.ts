import { requireSession } from "@/lib/session";
import { redirect } from "next/navigation";

export async function requireManager() {
  const session = await requireSession();
  if (session.role === "VIEWER") redirect("/dashboard?denied=1");
  return session;
}
export async function requireAdmin() {
  const session = await requireSession();
  if (session.role !== "ADMIN") redirect("/dashboard?denied=1");
  return session;
}
