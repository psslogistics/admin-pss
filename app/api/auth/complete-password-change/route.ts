import { NextResponse } from "next/server";
import { getRecoveryActor } from "@/lib/auth/recovery-actor";

const headers = { "Cache-Control": "private, no-store" };
// Compatibility with older UI only. Never clear the flag independently of a
// successful password update. The new reset route completes and verifies both.
export async function POST() {
  const actor = await getRecoveryActor();
  if (!actor.ok) return NextResponse.json({ error: actor.error }, { status: actor.status, headers });
  if (actor.profile.must_change_password !== false) return NextResponse.json({ error: "Complete the password update from the reset screen first." }, { status: 409, headers });
  return NextResponse.json({ ok: true }, { headers });
}
