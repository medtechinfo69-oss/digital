"use server";

import bcrypt from "bcryptjs";
import { z } from "zod";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { createSession, getSession } from "@/lib/session";
import { cookies, headers } from "next/headers";
import { consumeRateLimit, rateKey } from "@/lib/rate-limit";

const loginSchema = z.object({ email: z.email().max(254), password: z.string().min(1).max(128) });
export async function signIn(formData: FormData) {
  const parsed = loginSchema.safeParse({ email: formData.get("email"), password: formData.get("password") });
  if (!parsed.success) redirect("/login?error=invalid");
  const requestHeaders = await headers();
  const ip = requestHeaders.get("x-vercel-forwarded-for") ?? requestHeaders.get("x-forwarded-for")?.split(",")[0] ?? "unknown";
  const normalizedEmail = parsed.data.email.toLowerCase();
  const [ipAllowed, accountAllowed] = await Promise.all([
    consumeRateLimit(rateKey("login-ip", ip), 30, 900),
    consumeRateLimit(rateKey("login-account", normalizedEmail), 10, 900),
  ]);
  if (!ipAllowed || !accountAllowed) redirect("/login?error=limit");
  const user = await prisma.user.findUnique({ where: { email: normalizedEmail } });
  if (!user || !user.active || !(await bcrypt.compare(parsed.data.password, user.passwordHash))) redirect("/login?error=invalid");
  await createSession({ userId: user.id, email: user.email, name: user.name, role: user.role });
  await prisma.auditLog.create({ data: { userId: user.id, action: "auth.login", entity: "user", entityId: user.id } });
  redirect("/dashboard");
}

export async function signOut() {
  const session = await getSession();
  if (session) await prisma.auditLog.create({ data: { userId: session.userId, action: "auth.logout", entity: "user", entityId: session.userId } });
  (await cookies()).delete("prospectassur_session");
  revalidatePath("/");
  redirect("/login");
}
