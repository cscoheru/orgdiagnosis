// 通用问卷引擎的前端类型，与 backend/app/services/survey/question_types.py 对齐。
// 两边共用同一套语义：题目、条件、答案结构保持一致，避免"前端能填、后端拒收"。

export type QuestionType =
  | 'single'
  | 'multi'
  | 'matrix'
  | 'rank'
  | 'text'
  | 'gate'
  | 'scale';

export type ConditionOp =
  | 'in'
  | 'not_in'
  | 'eq'
  | 'ne'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'answered'
  | 'unanswered';

export interface QuestionOption {
  value: string;
  label: string;
}

export interface QuestionRow {
  value: string;
  label: string;
}

export interface QuestionCondition {
  question_id: string;
  op: ConditionOp;
  value?: string | number;
  values?: Array<string | number>;
}

export interface SurveyQuestion {
  id: string;
  type: QuestionType;
  title: string;
  description?: string;
  section_id?: string;
  required?: boolean;
  options?: QuestionOption[];
  rows?: QuestionRow[];
  columns?: QuestionOption[];
  max_select?: number;
  /** 多选题最少选几项（默认 2；显式 1 可放宽） */
  min_select?: number;
  max_chars?: number;
  condition?: QuestionCondition | null;
  audience?: string;
  is_group_heading?: boolean;
  notes?: string;
  research_questions?: string;
}

export interface SurveySection {
  id: string;
  title: string;
  description?: string;
  condition?: QuestionCondition | null;
}

export interface SurveyIdentityField {
  id: string;
  label: string;
  required?: boolean;
  options?: string[];
}

/** 单题作答：单选→string，多选/排序→string[]，矩阵→{行:列}，主观→string */
export type AnswerValue = string | string[] | Record<string, string> | null;
export type SurveyAnswers = Record<string, AnswerValue>;

export interface ScaleDimension {
  key: string;
  name: string;
  questions: string[];
  method: 'mean' | 'distribution';
  scale_max: number | null;
  unknown_options: string[];
  reverse?: string[];
  note?: string;
}

export interface ScaleIndicator {
  key: string;
  name: string;
  type: 'prevalence' | 'unknown_ratio' | 'rank_mean';
  question: string;
  options?: string[];
  values?: string[];
}

export interface ScaleSegment {
  by: string;
  label: string;
  groups: Record<string, string[]>;
  note?: string;
}

export interface ScoringModel {
  version: number;
  dimensions: ScaleDimension[];
  indicators: ScaleIndicator[];
  segments: ScaleSegment[];
  validity: { required_questions: string[]; min_completion: number };
  open_items: Array<{ question: string; reason: string }>;
}

export interface ImportPreview {
  title: string;
  intro: string[];
  sections: SurveySection[];
  questions: SurveyQuestion[];
  scoring_model: ScoringModel;
  scale_summary: {
    dimensions: number;
    indicators: number;
    segments: number;
    required_questions: number;
    open_items: number;
  };
  warnings: string[];
  confidence: number;
  stats: Record<string, number>;
  fingerprint: string;
  source_docx: string;
}

/**
 * 填写页题号口径。只影响显示：题目 id（A1/F9a）是条件跳转、量表维度、
 * 作答记录的锚点，任何情况下都不随这个设置改变。
 */
export type SurveyNumbering = 'sequential' | 'original';

export interface GenericPublicSurvey {
  survey: {
    title: string;
    description: string;
    anonymous: boolean;
    deadline: string | null;
    numbering?: SurveyNumbering;
  };
  sections: SurveySection[];
  questions: SurveyQuestion[];
  collect_identity: SurveyIdentityField[];
}

export interface RosterRow {
  row_no?: number;
  name: string;
  department?: string;
  zone?: string;
  level?: string;
  segment?: string;
  phone?: string;
  email?: string;
  wechat?: string;
  employee_id?: string;
  /** 名单里未识别的列，按原始表头存成键值 */
  extra?: Record<string, string>;
}

export interface RosterPreview {
  rows: RosterRow[];
  errors: Array<{ row_no: number; reason: string }>;
  duplicates: Array<{ name: string; department: string; rows: number[] }>;
  columns: Record<string, string>;
  header_found: boolean;
  detected: Record<string, string>;
  warnings?: string[];
  sheet_name?: string;
  sheets?: string[];
  extra_fields?: string[];
}

export interface RosterImportResult {
  created: number;
  items: unknown[];
  errors: Array<{ row_no: number; reason: string }>;
  duplicates: Array<{ name: string; department: string; rows: number[] }>;
  columns: Record<string, string>;
  rows?: RosterRow[];
  header_found?: boolean;
  detected?: Record<string, string>;
}

export interface SurveyLinkItem {
  key: string;
  name: string;
  department: string;
  level?: string;
  email: string;
  wechat: string;
  status: string;
  link: string;
}

export interface SurveyLinks {
  anonymous: boolean;
  link?: string;
  items: SurveyLinkItem[];
  total: number;
  wechat_text?: string;
}

export interface DimensionStat {
  name: string;
  mean: number | null;
  n: number;
}

export interface SurveyAnalysis {
  n: number;
  total_responses: number;
  dimensions: Record<string, DimensionStat>;
  by_segment: Record<string, Record<string, DimensionStat>>;
  distributions: Record<string, { n: number; counts: Record<string, number>; rates: Record<string, number> }>;
  indicators: Record<string, Record<string, unknown>>;
  skipped_other_version: number;
  survey_version: string;
}
