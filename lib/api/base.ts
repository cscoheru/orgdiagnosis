/**
 * API 根地址。
 *
 * 浏览器一律用同源相对路径：
 * - 后台域名 nginx 把 /api/ 转到 FastAPI；
 * - 问卷域名只放行 /api/v1/assessment/surveys/public/。
 * 客户端 bundle 里不再出现内部域名。
 *
 * 本地开发由 next.config.ts 的 dev rewrite 把 /api/* 代理到 8000。
 * 服务端（如果有 SSR 调用）用 API_INTERNAL_URL，绝不使用 NEXT_PUBLIC_*，
 * 避免域名被构建期内联进公开问卷的 JS。
 */
export function apiBase(): string {
  if (typeof window !== 'undefined') return '';
  return process.env.API_INTERNAL_URL || 'http://localhost:8000';
}
