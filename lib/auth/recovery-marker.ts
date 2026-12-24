import { createHmac, timingSafeEqual } from "node:crypto";

export const RECOVERY_COOKIE = "__Host-pss-employee-recovery";
export const RECOVERY_TTL_SECONDS = 600;
type Actor = { userId: string; sessionId: string };
type Purpose = "recovery-cookie" | "recovery-submit" | "required-submit";

function signature(secret: string, actor: Actor, purpose: Purpose, expires: number): string {
  return createHmac("sha256", secret).update(JSON.stringify(["pss-employee-recovery-v2", purpose, actor.userId, actor.sessionId, expires])).digest("base64url");
}

export function issueRecoveryProof(secret: string | undefined, actor: Actor, purpose: Purpose, now = Date.now()): string | null {
  if (!secret || !actor.userId || !actor.sessionId) return null;
  const expires = Math.floor(now / 1000) + RECOVERY_TTL_SECONDS;
  return `${expires}.${signature(secret, actor, purpose, expires)}`;
}

export function validRecoveryProof(secret: string | undefined, proof: unknown, actor: Actor, purpose: Purpose, now = Date.now()): boolean {
  if (!secret || !actor.userId || !actor.sessionId || typeof proof !== "string") return false;
  const match = proof.match(/^(\d{10,12})\.([A-Za-z0-9_-]{43})$/);
  if (!match) return false;
  const expires = Number(match[1]), current = Math.floor(now / 1000);
  if (!Number.isSafeInteger(expires) || expires <= current || expires > current + RECOVERY_TTL_SECONDS) return false;
  const actual = Buffer.from(match[2], "utf8"), expected = Buffer.from(signature(secret, actor, purpose, expires), "utf8");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function recoveryCookieOptions(maxAge = RECOVERY_TTL_SECONDS) {
  return { httpOnly: true, secure: true, sameSite: "lax" as const, maxAge, path: "/" };
}
