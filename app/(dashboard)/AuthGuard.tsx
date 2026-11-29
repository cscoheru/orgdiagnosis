'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';

/**
 * 后台路由守卫：没有有效登录会话时跳转登录页。
 *
 * 真正的数据边界在 API 中间件；这里只负责页面层的体验，避免未登录时
 * 闪一下后台骨架。`/api/auth/me` 在 AUTH_ENABLED=false 的本地开发环境
 * 返回 dev 用户，守卫会放行。
 */
export default function AuthGuard({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/auth/me', { cache: 'no-store' })
      .then((res) => {
        if (cancelled) return;
        if (res.ok) setReady(true);
        else router.replace('/login');
      })
      .catch(() => {
        if (!cancelled) router.replace('/login');
      });
    return () => {
      cancelled = true;
    };
  }, [router]);

  if (!ready) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center">
        <div className="w-6 h-6 border-2 border-blue-600 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }
  return <>{children}</>;
}
