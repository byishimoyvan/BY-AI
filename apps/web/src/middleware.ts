import { NextRequest, NextResponse } from 'next/server';

const PUBLIC_PATHS = [
  '/login',
  '/signup',
  '/api/auth/login',
  '/api/auth/signup',
];

const AUTHED_PATHS = [
  '/dashboard',
  '/chat',
  '/projects',
  '/knowledge',
  '/terminal',
  '/network',
  '/labs',
  '/tools',
  '/approvals',
  '/activity',
  '/security',
  '/settings',
];

export function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (pathname === '/' || pathname === '') {
    return NextResponse.redirect(new URL('/dashboard', request.url));
  }

  const isPublic = PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(p + '/'));
  const isAuthRequired = AUTHED_PATHS.some((p) => pathname.startsWith(p));

  const isApiProtected =
    pathname.startsWith('/api/') &&
    !PUBLIC_PATHS.some((p) => pathname.startsWith(p + '/') || pathname === p);

  if ((isAuthRequired || isApiProtected) && !isPublic) {
    const token = request.cookies.get('byai_session')?.value;
    if (!token) {
      if (pathname.startsWith('/api/')) {
        return NextResponse.json(
          { success: false, error: { code: 'UNAUTHENTICATED', message: 'Authentication required.' } },
          { status: 401 }
        );
      }
      const url = new URL('/login', request.url);
      url.searchParams.set('next', pathname);
      return NextResponse.redirect(url);
    }
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|public|.*\\.(?:png|jpg|jpeg|svg|gif|ico|webp|css|js)$).*)',
  ],
};