import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  transpilePackages: ['@xyflow/react'],
  // Emit .next/standalone so the runtime image only needs node + traced deps.
  output: 'standalone',
  experimental: {},
  // 本地开发没有 nginx：把相对 /api/* 代理到 FastAPI。
  // 生产环境浏览器一律同源（见 lib/api/base.ts），不启用 rewrite。
  async rewrites() {
    if (process.env.NODE_ENV === 'production') return [];
    const target = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000';
    return [{ source: '/api/:path*', destination: `${target}/api/:path*` }];
  },
};

export default nextConfig;
