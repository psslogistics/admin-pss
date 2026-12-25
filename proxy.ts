import { type NextRequest } from 'next/server'
import { updateSession } from '@/lib/supabase/proxy'

export async function proxy(request: NextRequest) { return updateSession(request) }

export const config = { matcher: ['/((?!_next/static/|_next/image$|(?:favicon\\.ico|auth-login-hero\\.(?:png|webp)|pss-logo\\.png|pss-mark\\.png|file\\.svg|globe\\.svg|next\\.svg|vercel\\.svg|window\\.svg)$).*)'] }
