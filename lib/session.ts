import { SignJWT, jwtVerify } from "jose";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";

export type UserRole = "ADMIN" | "MANAGER" | "VIEWER";
const COOKIE_NAME = "prospectassur_session";
function sessionKey() {
  const configuredSecret = process.env.SESSION_SECRET;
  if (process.env.NODE_ENV === "production" && (!configuredSecret || configuredSecret.length < 32)) throw new Error("SESSION_SECRET must be configured with at least 32 characters in production.");
  return new TextEncoder().encode(configuredSecret || "development-only-secret-change-me-32chars");
}
export type Session = { userId: string; email: string; name: string; role: UserRole };

export async function createSession(session: Session) {
  const token = await new SignJWT(session).setProtectedHeader({ alg: "HS256" }).setIssuedAt().setExpirationTime("8h").sign(sessionKey());
  (await cookies()).set(COOKIE_NAME, token, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", maxAge: 60 * 60 * 8 });
}

export async function getSession(): Promise<Session | null> {
  const token = (await cookies()).get(COOKIE_NAME)?.value;
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, sessionKey());
    if (!payload.userId || !payload.email || !payload.role) return null;
    return { userId: String(payload.userId), email: String(payload.email), name: String(payload.name ?? ""), role: payload.role as UserRole };
  } catch { return null; }
}

export async function requireSession() {
  const session = await getSession();
  if (!session) redirect("/login");
  return session;
}
