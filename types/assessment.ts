import type { SurveyAnswers, SurveyIdentityField, SurveyQuestion, SurveySection } from './survey';

export interface OPIQuestionItem {
  text: string;
  dim_code: string;
  dim_name: string;
}

export interface OPIQuestion {
  index: number;
  items: OPIQuestionItem[];
}

export interface OPIDimension {
  code: string;
  name: string;
  item_count: number;
}

export interface OPIQuestionsData {
  total_questions: number;
  total_items: number;
  categories: Record<string, { name: string; name_en: string }>;
  dimensions: Record<string, OPIDimension[]>;
  questions: OPIQuestion[];
}

export interface OPIProfile {
  _key: string;
  properties: {
    project_id: string;
    employee_name: string;
    status: string;
    dimension_scores: Record<string, number>;
    positive_scores?: Record<string, number>;
    negative_scores?: Record<string, number>;
    converted_scores?: Record<string, number>;
    consistency?: {
      dimensions: Record<string, {
        positive: number;
        negative_abs: number;
        inconsistency: number;
        inconsistency_pct: string;
        is_inconsistent: boolean;
        is_over50: boolean;
      }>;
      inconsistent_count: number;
      over50_count: number;
      is_valid: boolean;
      validity_note: string;
    };
    normalized_scores?: Record<string, number>;
    ts_category_score: number;
    fe_category_score: number;
    rp_category_score: number;
    completed_at?: string;
  };
}

export interface STARElements {
  situation: string;
  task: string;
  action: string;
  result: string;
}

export interface STARCase {
  id: string;
  title: string;
  transcript_text: string;
  star_elements: STARElements;
  selected_for_report: boolean;
}

export interface STARAssessment {
  _key: string;
  properties: {
    project_id: string;
    employee_name: string;
    department?: string;
    position?: string;
    initial_level?: string;
    status: 'extracting' | 'review' | 'scored';
    star_cases?: STARCase[];
    star_elements?: STARElements;
    management_level?: string;
    management_capabilities?: Record<string, string>;
    potential_qualities?: Record<string, number>;
    talent_type?: string;
    position_match?: string;
    competency_level?: string;
    evaluation_opinion?: string;
    deployment_suggestion?: string;
    consultant_notes?: string;
  };
}

export interface AssessmentSession {
  _key: string;
  properties: {
    project_id: string;
    session_name: string;
    opi_count: number;
    star_count: number;
    talent_distribution?: Record<string, number>;
    status: string;
  };
}

export interface TeamSummary {
  star_count: number;
  opi_count: number;
  talent_distribution: Record<string, number>;
  level_distribution: Record<string, number>;
}

// ──────────────────────────────────────────────
// 问卷管理 Survey Management
// ──────────────────────────────────────────────

export interface Survey {
  _key: string;
  properties: {
    project_id: string;
    title: string;
    description: string;
    template: 'opi' | 'likert' | '360' | 'custom';
    status: 'draft' | 'published' | 'closed';
    anonymous: boolean;
    deadline: string | null;
    created_at: string;
    published_at: string | null;
    /** 通用问卷（custom 模板）才有 */
    questions?: SurveyQuestion[];
    sections?: SurveySection[];
    scoring_model?: import('./survey').ScoringModel;
    /** 填写页题号口径（只影响显示，题目 id 不变） */
    numbering?: import('./survey').SurveyNumbering;
    share_token?: string;
    collect_identity?: SurveyIdentityField[];
    send_config?: {
      email_subject?: string;
      email_body?: string;
      sender_name?: string;
    };
    source_docx?: string;
    import_warnings?: string[];
  };
}

export interface SurveyParticipant {
  _key: string;
  properties: {
    survey_id: string;
    project_id: string;
    name: string;
    department: string;
    /** 名单导入的片区/区域 */
    zone?: string;
    /** 名单导入的层级/职级 */
    level?: string;
    /** 名单导入的手机/联系方式 */
    phone?: string;
    invite_token: string;
    response_key: string | null;
    status: 'invited' | 'in_progress' | 'completed';
    invited_at: string;
    completed_at: string | null;
    /** 名单导入时带进来的联系方式，OPI 手建参与者可能没有 */
    email?: string;
    wechat?: string;
    employee_id?: string;
    last_sent_at?: string;
    send_log?: Array<{ channel: string; to: string; at: string; by: string }>;
  };
}

export interface SurveyResponse {
  _key: string;
  properties: {
    survey_id: string;
    project_id: string;
    participant_key: string;
    participant_name: string;
    template: string;
    status: 'in_progress' | 'submitted';
    /**
     * OPI 是 {most, least}，通用问卷是 AnswerValue
     * （单选 string / 多选 string[] / 矩阵 Record<行, 列> / 主观 string）。
     */
    answers: Record<string, unknown>;
    /** 匿名问卷让访客自填的身份字段 */
    identity?: Record<string, unknown>;
    converted_scores?: Record<string, number>;
    consistency?: OPIProfile['properties']['consistency'];
    dimension_scores?: Record<string, number>;
    positive_scores?: Record<string, number>;
    negative_scores?: Record<string, number>;
    ts_category?: number;
    fe_category?: number;
    rp_category?: number;
    started_at: string;
    submitted_at: string | null;
  };
}

export interface SurveyStats {
  total: number;
  invited: number;
  in_progress: number;
  completed: number;
  completion_rate: number;
  by_department: Record<string, { total: number; completed: number }>;
  /** 实际收到的已提交作答数（含匿名），与人头统计是两套口径 */
  submitted_responses?: number;
  /** 其中匿名作答数 */
  anonymous_submitted?: number;
  /** 按片区：submitted=已作答，total/completed 来自名单（匿名问卷为 0） */
  by_zone?: Record<string, { submitted: number; total: number; completed: number }>;
  /** 识别出的“片区”填空题 id（用于说明统计口径） */
  zone_question_id?: string | null;
  /** 单选题分布：题号 -> 每个选项的已提交份数（S1 岗位类别等） */
  by_question?: Record<string, SurveyQuestionBreakdown>;
  /** 每日提交份数，日期为 YYYY-MM-DD（服务器时区） */
  by_day?: Record<string, number>;
  /** 答题时长分布：只统计前端计时有效（30 秒—4 小时）的作答，其余计入 unknown */
  duration?: {
    n: number;
    median_seconds: number | null;
    buckets: { key: string; label: string; count: number }[];
    unknown: number;
  };
  /** 用来做人群分层的那道单选题（默认取 scoring_model 声明的分层字段） */
  segment_question_id?: string | null;
}

export interface SurveyQuestionBreakdown {
  question_id: string;
  title: string;
  options: { value: string; label: string; count: number }[];
  /** 已提交但没答/答了不在选项里的份数 */
  unanswered: number;
  /** 已提交总份数（各选项 + unanswered 之和） */
  total: number;
}

export interface PublicSurveyData {
  survey: {
    title: string;
    description: string;
    template: string;
    anonymous?: boolean;
    deadline?: string | null;
    /** 填写页题号口径（只影响显示） */
    numbering?: import('./survey').SurveyNumbering;
  };
  participant: {
    name: string;
    key: string;
    status: string;
  };
  /** OPI 模板返回五选二题目，custom 模板返回通用题目 */
  questions: OPIQuestion[] | SurveyQuestion[];
  sections?: SurveySection[];
  collect_identity?: SurveyIdentityField[];
  total_questions: number;
  draft_answers: Record<string, { most: number; least: number }> | SurveyAnswers | null;
}
