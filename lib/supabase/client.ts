import { createBrowserClient } from '@supabase/ssr'
import { authCookieOptions } from '@/lib/auth/workspace-routing'

export function createClient() {
  const hostname = typeof window === 'undefined' ? '' : window.location.host;
  return createBrowserClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    { cookieOptions: authCookieOptions(hostname, typeof window !== 'undefined' && window.location.protocol === 'https:') },
  )
}
