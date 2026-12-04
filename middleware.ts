import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { createMiddlewareSupabase } from '@/lib/supabase/middleware';

export async function middleware(req: NextRequest) {
  const ms = createMiddlewareSupabase(req);

  const { data: { user } } = await ms.supabase.auth.getUser();

  // Protect dashboard routes
  if (req.nextUrl.pathname.startsWith('/dashboard')) {
    if (!user) {
      console.log('[middleware] No session for path', req.nextUrl.pathname, 'cookies:', req.cookies.getAll().length);
      return ms.redirect(new URL('/auth/login', req.url));
    }

    const { data: profile, error } = await ms.supabase
      .from('profiles')
      .select('role, must_change_password')
      .eq('id', user.id)
      .single();
    if (error || !profile) {
      return ms.redirect(new URL('/auth/login', req.url));
    }

    if (profile.must_change_password) {
      return ms.redirect(new URL('/auth/set-password', req.url));
    }

    if (req.nextUrl.pathname.startsWith('/dashboard/admin') && profile.role !== 'admin') {
      console.log('[middleware] Non-admin attempted admin route', req.nextUrl.pathname, 'user:', user.id);
      return ms.redirect(new URL('/dashboard', req.url));
    }
  }

  return ms.response();
}

export const config = {
  matcher: ['/dashboard/:path*']
};
