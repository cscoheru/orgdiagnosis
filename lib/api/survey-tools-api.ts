import type {
  GenericPublicSurvey,
  ImportPreview,
  RosterImportResult,
  RosterPreview,
  RosterRow,
  ScoringModel,
  SurveyAnalysis,
  SurveyAnswers,
  SurveyLinks,
  SurveyQuestion,
  SurveySection,
} from '@/types/survey';
import { readApiError } from './http-error';
import { apiBase } from './base';

async function jsonFetch<T>(path: string, options?: RequestInit): Promise<T> {
  const res = await fetch(`${apiBase()}${path}`, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  if (!res.ok) throw new Error(await readApiError(res));
  return res.json() as Promise<T>;
}

/** 上传文件：不能带 Content-Type，浏览器要自己加 boundary。 */
async function uploadFetch<T>(path: string, file: File): Promise<T> {
  const form = new FormData();
  form.append('file', file);
  const res = await fetch(`${apiBase()}${path}`, { method: 'POST', body: form });
  if (!res.ok) throw new Error(await readApiError(res));
  return res.json() as Promise<T>;
}

// ── 导入与编辑 ──

export async function previewDocxImport(file: File): Promise<ImportPreview> {
  return uploadFetch<ImportPreview>('/api/v1/assessment/surveys/import/preview', file);
}

export async function applyDocxImport(
  key: string,
  payload: ImportPreview,
): Promise<{ survey: unknown; scale_summary: ImportPreview['scale_summary']; fingerprint: string }> {
  return jsonFetch(`/api/v1/assessment/surveys/${key}/import`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function updateQuestions(
  key: string,
  questions: SurveyQuestion[],
  sections: SurveySection[],
): Promise<{ survey: unknown }> {
  return jsonFetch(`/api/v1/assessment/surveys/${key}/questions`, {
    method: 'PATCH',
    body: JSON.stringify({ questions, sections }),
  });
}

export async function updateScale(key: string, scoringModel: ScoringModel) {
  return jsonFetch<{ survey: unknown }>(`/api/v1/assessment/surveys/${key}/scale`, {
    method: 'PATCH',
    body: JSON.stringify({ scoring_model: scoringModel }),
  });
}

export async function regenerateScale(key: string) {
  return jsonFetch<{ scoring_model: ScoringModel; scale_summary: ImportPreview['scale_summary'] }>(
    `/api/v1/assessment/surveys/${key}/scale/regenerate`,
    { method: 'POST' },
  );
}

// ── 名单与链接 ──

export async function importRoster(key: string, file: File): Promise<RosterImportResult> {
  return uploadFetch<RosterImportResult>(`/api/v1/assessment/surveys/${key}/participants/import`, file);
}

export async function previewRoster(key: string, file: File): Promise<RosterPreview> {
  return uploadFetch<RosterPreview>(`/api/v1/assessment/surveys/${key}/participants/import/preview`, file);
}

export async function confirmRoster(
  key: string,
  rows: RosterRow[],
): Promise<RosterImportResult> {
  return jsonFetch<RosterImportResult>(
    `/api/v1/assessment/surveys/${key}/participants/import/confirm`,
    { method: 'POST', body: JSON.stringify({ rows }) },
  );
}

export async function getSurveyLinks(key: string, baseUrl?: string): Promise<SurveyLinks> {
  const query = baseUrl ? `?base_url=${encodeURIComponent(baseUrl)}` : '';
  return jsonFetch<SurveyLinks>(`/api/v1/assessment/surveys/${key}/links${query}`);
}

export async function getShareLink(key: string): Promise<{ share_token: string; link: string }> {
  return jsonFetch(`/api/v1/assessment/surveys/${key}/share`, { method: 'POST' });
}

// ── 导出 ──

export async function downloadTracking(key: string, fmt: 'xlsx' | 'csv' | 'txt', baseUrl?: string) {
  const params = new URLSearchParams({ fmt });
  if (baseUrl) params.set('base_url', baseUrl);
  const res = await fetch(`${apiBase()}/api/v1/assessment/surveys/${key}/participants/export?${params}`);
  if (!res.ok) throw new Error(await readApiError(res));

  const disposition = res.headers.get('Content-Disposition') || '';
  const match = disposition.match(/filename\*=UTF-8''([^;]+)/);
  const filename = match ? decodeURIComponent(match[1]) : `完成情况.${fmt}`;

  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

// ── 发送 ──

export interface SendChannels {
  email: { available: boolean; reason: string };
  wechat: { available: boolean; mode: string; note: string };
}

export async function getSendChannels(key: string): Promise<SendChannels> {
  return jsonFetch<SendChannels>(`/api/v1/assessment/surveys/${key}/send/channels`);
}

export async function sendSurveyEmails(
  key: string,
  opts: { participant_keys?: string[]; subject?: string; body?: string; base_url?: string } = {},
): Promise<{ sent: number; skipped: number; failed: Array<{ name: string; email: string; error: string }> }> {
  return jsonFetch(`/api/v1/assessment/surveys/${key}/send/email`, {
    method: 'POST',
    body: JSON.stringify(opts),
  });
}

// ── 统计 ──

export async function getSurveyAnalysis(key: string, segmentBy?: string): Promise<SurveyAnalysis> {
  const query = segmentBy ? `?segment_by=${encodeURIComponent(segmentBy)}` : '';
  return jsonFetch<SurveyAnalysis>(`/api/v1/assessment/surveys/${key}/analysis${query}`);
}

// ── 公开作答（匿名共享链接） ──

export interface AnonymousSurveyData extends GenericPublicSurvey {
  /** 同一设备已提交过：前端直接显示完成页，不再给表单 */
  already_submitted?: boolean;
  /** 设了访问口令且本次没给对：questions 为空，前端先渲染口令页 */
  requires_code?: boolean;
}

/**
 * 口令只走请求头，不进 URL：GET 的 query 会落到 nginx 访问日志和浏览器历史里，
 * 而这是发给全体填答人的共享串。前端也只在内存里持有，刷新即丢。
 *
 * 设备码也走请求头：打开问卷的限流按设备码分桶。办公室 WiFi 下几十号人共用一个
 * 出口 IP，只按 IP 分桶的话一个人刷新几次就把全公司都挡在 429 外面了。
 */
function accessCodeHeaders(accessCode?: string | null): Record<string, string> {
  return accessCode ? { 'X-Access-Code': accessCode } : {};
}

export async function getAnonymousSurvey(
  shareToken: string,
  deviceId?: string,
  accessCode?: string | null,
): Promise<AnonymousSurveyData> {
  const query = deviceId ? `?device_id=${encodeURIComponent(deviceId)}` : '';
  return jsonFetch<AnonymousSurveyData>(
    `/api/v1/assessment/surveys/public/a/${shareToken}${query}`,
    {
      headers: {
        ...(deviceId ? { 'X-Device-Id': deviceId } : {}),
        ...accessCodeHeaders(accessCode),
      },
    },
  );
}

export async function submitAnonymousSurvey(
  shareToken: string,
  answers: SurveyAnswers,
  identity: Record<string, string> = {},
  deviceId?: string,
  accessCode?: string | null,
  durationSeconds?: number,
): Promise<{ submitted: boolean; response_key: string }> {
  return jsonFetch(`/api/v1/assessment/surveys/public/a/${shareToken}/submit`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(deviceId ? { 'X-Device-Id': deviceId } : {}),
      ...accessCodeHeaders(accessCode),
    },
    body: JSON.stringify({
      answers,
      identity,
      ...(deviceId ? { device_id: deviceId } : {}),
      ...(durationSeconds ? { duration_seconds: durationSeconds } : {}),
    }),
  });
}

// ── 访问口令（顾问端） ──

/** 设置或清除匿名共享链接的访问口令；传 null / 空串即清除。 */
export async function setSurveyAccessCode(
  key: string,
  code: string | null,
): Promise<{ requires_code: boolean }> {
  return jsonFetch<{ requires_code: boolean }>(`/api/v1/assessment/surveys/${key}/access-code`, {
    method: 'POST',
    body: JSON.stringify({ code }),
  });
}

// ── 公开作答（署名个人链接） ──

export async function saveNamedProgress(token: string, answers: SurveyAnswers) {
  return jsonFetch<{ saved: boolean; response_key: string }>(
    `/api/v1/assessment/surveys/public/${token}/save`,
    { method: 'POST', body: JSON.stringify({ answers }) },
  );
}

export async function submitNamedSurvey(
  token: string,
  answers: SurveyAnswers,
  identity: Record<string, string> = {},
) {
  return jsonFetch<{ submitted: boolean }>(
    `/api/v1/assessment/surveys/public/${token}/submit`,
    { method: 'POST', body: JSON.stringify({ answers, identity }) },
  );
}
