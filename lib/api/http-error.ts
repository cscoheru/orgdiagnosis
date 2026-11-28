/** 统一解析接口错误：FastAPI 的 HTTPException 把原因放在 detail 里，要透给用户。 */
export async function readApiError(res: Response): Promise<string> {
  try {
    const body = await res.json();
    const detail = body?.detail ?? body?.error;
    if (typeof detail === 'string') return detail;
    if (Array.isArray(detail)) {
      return detail.map((d: { msg?: string }) => d.msg || JSON.stringify(d)).join('；');
    }
    if (detail) return JSON.stringify(detail);
  } catch { /* 非 JSON 响应 */ }
  return `请求失败（${res.status}）`;
}
