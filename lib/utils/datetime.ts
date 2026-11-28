/**
 * 服务端时间统一解析。
 *
 * 后端 `_now_iso()` 返回 `datetime.utcnow().isoformat()`，例如
 * `2026-11-28T10:21:20.186640` —— 带时间、但不带时区。浏览器按本地时间解析
 * 这种字符串，在东八区会整体偏早 8 小时。
 *
 * 这里把「没有时区信息」的 ISO 串按 UTC 处理；已经带 Z / +08:00 的原样解析。
 */
export function parseServerTime(value?: string | null): Date | null {
  if (!value) return null;
  const hasZone = /(?:Z|[+-]\d{2}:?\d{2})$/.test(value);
  const parsed = new Date(hasZone ? value : `${value}Z`);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/** 展示用本地时间；无法解析时返回 '-'。 */
export function formatServerTime(value?: string | null): string {
  const date = parseServerTime(value);
  return date ? date.toLocaleString('zh-CN', { hour12: false }) : '-';
}

/** 只要日期部分（列表页“创建于/提交于”）。 */
export function formatServerDate(value?: string | null): string {
  const date = parseServerTime(value);
  return date ? date.toLocaleDateString('zh-CN') : '-';
}
