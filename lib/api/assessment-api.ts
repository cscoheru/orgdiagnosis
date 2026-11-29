import type {
  OPIQuestionsData,
  OPIProfile,
  STARAssessment,
  AssessmentSession,
  TeamSummary,
  Survey,
  SurveyParticipant,
  SurveyResponse,
  SurveyStats,
  PublicSurveyData,
} from '@/types/assessment';
import { readApiError } from './http-error';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000';

async function apiFetch<T>(path: string, options?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  // 后端把可操作的原因放在 detail 里（例如「已有 12 份作答，不能删除」），
  // 只报 "400 Bad Request" 等于把用户该做的下一步吞掉了。
  if (!res.ok) throw new Error(await readApiError(res));
  return res.json();
}

// OPI
export async function getOPIQuestions(): Promise<OPIQuestionsData> {
  const data = await apiFetch<{ total: number; questions: OPIQuestionsData['questions'] }>('/api/v1/assessment/opi/questions');
  // Questions are returned flat, need full data for dimensions
  const res = await fetch('/api/v1/assessment/opi/questions');
  return res.json() as Promise<OPIQuestionsData>;
}

export async function submitOPI(projectId: string, employeeName: string, responses: Record<string, { most: number; least: number }>) {
  return apiFetch<{ profile: OPIProfile; scores: any }>('/api/v1/assessment/opi/submit', {
    method: 'POST',
    body: JSON.stringify({ project_id: projectId, employee_name: employeeName, responses }),
  });
}

export async function analyzeOPI(projectId: string, employeeName: string, responses: Record<string, { most: number; least: number }>) {
  return apiFetch<{ profile: OPIProfile; analysis: any }>('/api/v1/assessment/opi/analyze', {
    method: 'POST',
    body: JSON.stringify({ project_id: projectId, employee_name: employeeName, responses }),
  });
}

export async function listOPIProfiles(projectId: string) {
  return apiFetch<{ items: OPIProfile[]; total: number }>(`/api/v1/assessment/opi/profiles?project_id=${projectId}`);
}

// STAR
export async function createSTARAssessment(projectId: string, employeeName: string, extra?: { department?: string; position?: string; initial_level?: string }) {
  return apiFetch<{ assessment: STARAssessment }>('/api/v1/assessment/star/create', {
    method: 'POST',
    body: JSON.stringify({ project_id: projectId, employee_name: employeeName, ...extra }),
  });
}

export async function extractSTARCase(key: string, transcriptText: string, title?: string) {
  return apiFetch<{ assessment: STARAssessment; case: any }>(`/api/v1/assessment/star/${key}/extract-case`, {
    method: 'POST',
    body: JSON.stringify({ transcript_text: transcriptText, title }),
  });
}

export async function updateSTARCase(key: string, caseId: string, updates: { star_elements?: Record<string, string>; title?: string; selected_for_report?: boolean }) {
  return apiFetch<{ assessment: STARAssessment }>(`/api/v1/assessment/star/${key}/case/${caseId}`, {
    method: 'PATCH',
    body: JSON.stringify(updates),
  });
}

export async function deleteSTARCase(key: string, caseId: string) {
  return apiFetch<{ assessment: STARAssessment }>(`/api/v1/assessment/star/${key}/case/${caseId}`, {
    method: 'DELETE',
  });
}

export async function extractSTAR(projectId: string, employeeName: string, transcriptText: string, extra?: { department?: string; position?: string; initial_level?: string }) {
  return apiFetch<{ assessment: STARAssessment }>('/api/v1/assessment/star/extract', {
    method: 'POST',
    body: JSON.stringify({ project_id: projectId, employee_name: employeeName, transcript_text: transcriptText, ...extra }),
  });
}

export async function reviewSTAR(key: string, starElements: Record<string, string>) {
  return apiFetch<{ assessment: STARAssessment }>(`/api/v1/assessment/star/${key}/review`, {
    method: 'PATCH',
    body: JSON.stringify({ star_elements: starElements }),
  });
}

export async function scoreSTAR(key: string) {
  return apiFetch<{ assessment: STARAssessment; scoring: any }>(`/api/v1/assessment/star/${key}/score`, {
    method: 'POST',
  });
}

export async function listSTARAssessments(projectId: string) {
  return apiFetch<{ items: STARAssessment[]; total: number }>(`/api/v1/assessment/star/assessments?project_id=${projectId}`);
}

// Session
export async function createSession(projectId: string, sessionName: string) {
  return apiFetch<{ session: AssessmentSession }>('/api/v1/assessment/sessions', {
    method: 'POST',
    body: JSON.stringify({ project_id: projectId, session_name: sessionName }),
  });
}

export async function listSessions(projectId: string) {
  return apiFetch<{ items: AssessmentSession[]; total: number }>(`/api/v1/assessment/sessions?project_id=${projectId}`);
}

// Report
export async function getTeamSummary(projectId: string, sessionId?: string) {
  const query = sessionId ? `&session_id=${sessionId}` : '';
  return apiFetch<TeamSummary>(`/api/v1/assessment/team-summary?project_id=${projectId}${query}`);
}

export async function generateReport(projectId: string, sessionId: string, clientName: string) {
  return apiFetch<{ report: any; slide_count: number; pptx_path: string }>('/api/v1/assessment/reports/generate', {
    method: 'POST',
    body: JSON.stringify({ project_id: projectId, session_id: sessionId, client_name: clientName, report_type: 'full' }),
  });
}

// ──────────────────────────────────────────────
// 问卷管理 Survey Management
// ──────────────────────────────────────────────

export async function createSurvey(projectId: string, title: string, template: string = 'opi', options?: { description?: string; anonymous?: boolean; deadline?: string }) {
  return apiFetch<{ survey: Survey }>('/api/v1/assessment/surveys', {
    method: 'POST',
    body: JSON.stringify({ project_id: projectId, title, template, ...options }),
  });
}

export async function listSurveys(projectId: string) {
  return apiFetch<{ items: Survey[]; total: number }>(`/api/v1/assessment/surveys?project_id=${projectId}`);
}

/** 复刻问卷结构（题目/章节/量表/设置），不复制参与者和作答，新问卷为草稿。 */
export async function cloneSurvey(key: string, title?: string) {
  return apiFetch<{ survey: Survey }>(`/api/v1/assessment/surveys/${key}/clone`, {
    method: 'POST',
    body: JSON.stringify(title ? { title } : {}),
  });
}

export async function getSurveyDetail(key: string) {
  return apiFetch<{ survey: Survey; stats: SurveyStats }>(`/api/v1/assessment/surveys/${key}`);
}

export async function updateSurvey(key: string, updates: Partial<Pick<Survey['properties'],
  'title' | 'description' | 'anonymous' | 'deadline' | 'template' |
  'collect_identity' | 'send_config' | 'questions' | 'sections' | 'scoring_model' | 'numbering'
>>) {
  return apiFetch<{ survey: Survey }>(`/api/v1/assessment/surveys/${key}`, {
    method: 'PATCH',
    body: JSON.stringify(updates),
  });
}

export async function deleteSurvey(key: string) {
  return apiFetch<{ deleted: boolean }>(`/api/v1/assessment/surveys/${key}`, { method: 'DELETE' });
}

export async function publishSurvey(key: string) {
  return apiFetch<{ survey: Survey }>(`/api/v1/assessment/surveys/${key}/publish`, { method: 'POST' });
}

export async function closeSurvey(key: string) {
  return apiFetch<{ survey: Survey }>(`/api/v1/assessment/surveys/${key}/close`, { method: 'POST' });
}

export async function reopenSurvey(key: string) {
  return apiFetch<{ survey: Survey }>(`/api/v1/assessment/surveys/${key}/reopen`, { method: 'POST' });
}

export async function unpublishSurvey(key: string) {
  return apiFetch<{ survey: Survey }>(`/api/v1/assessment/surveys/${key}/unpublish`, { method: 'POST' });
}

export async function addParticipants(surveyKey: string, names: string[], department?: string) {
  return apiFetch<{ participants: SurveyParticipant[]; added: number }>(`/api/v1/assessment/surveys/${surveyKey}/participants`, {
    method: 'POST',
    body: JSON.stringify({ names, department }),
  });
}

export async function listParticipants(surveyKey: string) {
  return apiFetch<{ items: SurveyParticipant[]; total: number }>(`/api/v1/assessment/surveys/${surveyKey}/participants`);
}

export async function deleteParticipant(surveyKey: string, participantKey: string) {
  return apiFetch<{ deleted: boolean }>(`/api/v1/assessment/surveys/${surveyKey}/participants/${participantKey}`, { method: 'DELETE' });
}

export async function getSurveyStats(surveyKey: string) {
  return apiFetch<SurveyStats>(`/api/v1/assessment/surveys/${surveyKey}/stats`);
}

export async function listSurveyResponses(surveyKey: string) {
  return apiFetch<{ items: SurveyResponse[]; total: number }>(`/api/v1/assessment/surveys/${surveyKey}/responses`);
}

export async function getSurveyResponse(surveyKey: string, responseKey: string) {
  return apiFetch<{ response: SurveyResponse }>(`/api/v1/assessment/surveys/${surveyKey}/responses/${responseKey}`);
}

// Public survey endpoints (no auth required)
export async function getPublicSurvey(inviteToken: string) {
  return apiFetch<PublicSurveyData>(`/api/v1/assessment/surveys/public/${inviteToken}`);
}

export async function savePublicProgress(inviteToken: string, answers: Record<string, { most: number; least: number }>) {
  return apiFetch<{ saved: boolean; response_key: string }>(`/api/v1/assessment/surveys/public/${inviteToken}/save`, {
    method: 'POST',
    body: JSON.stringify({ answers }),
  });
}

export async function submitPublicSurvey(inviteToken: string, answers: Record<string, { most: number; least: number }>) {
  return apiFetch<{ submitted: boolean; response: SurveyResponse; analysis?: any }>(`/api/v1/assessment/surveys/public/${inviteToken}/submit`, {
    method: 'POST',
    body: JSON.stringify({ answers }),
  });
}
