// 前端的分支求值，与 backend/app/services/survey/question_types.py 一一对应。
// 必须逐条对齐：前端藏题而后端要求作答，或反过来，都会让填答人卡在提交页。
import type {
  AnswerValue,
  QuestionCondition,
  SurveyAnswers,
  SurveyQuestion,
  SurveySection,
} from '@/types/survey';

const KNOWN_OPS = new Set([
  'in', 'not_in', 'eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'answered', 'unanswered',
]);

export function isEmpty(value: AnswerValue | undefined): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === 'string') return value.trim() === '';
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === 'object') return Object.keys(value).length === 0;
  return false;
}

export function selectedValues(value: AnswerValue | undefined): string[] {
  if (isEmpty(value)) return [];
  if (Array.isArray(value)) return value.map(String);
  if (value && typeof value === 'object') {
    return Object.values(value).filter((v) => v !== null && v !== undefined).map(String);
  }
  return [String(value)];
}

function asNumber(value: unknown): number | null {
  if (typeof value === 'number') return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isNaN(parsed) ? null : parsed;
  }
  return null;
}

/** 无条件 → 显示；条件不完整或不认识 → 显示（fail-open）。 */
export function evalCondition(
  condition: QuestionCondition | null | undefined,
  answers: SurveyAnswers,
): boolean {
  if (!condition) return true;
  const qid = condition.question_id;
  const op = condition.op;
  if (!qid) return true;
  if (!op || !KNOWN_OPS.has(op)) return true;

  const actual = answers[qid];

  if (op === 'answered') return !isEmpty(actual);
  if (op === 'unanswered') return isEmpty(actual);

  if (op === 'in' || op === 'not_in') {
    const wanted = new Set(
      (condition.values ?? (condition.value !== undefined ? [condition.value] : []))
        .filter((v) => v !== null && v !== undefined)
        .map(String),
    );
    const hit = selectedValues(actual).some((v) => wanted.has(v));
    return op === 'in' ? hit : !hit;
  }

  if (op === 'eq' || op === 'ne') {
    const got = selectedValues(actual);
    const equal = got.length > 0 && got.includes(String(condition.value));
    return op === 'eq' ? equal : !equal;
  }

  const expected = asNumber(condition.value);
  const current = asNumber(actual);
  if (expected === null || current === null) return false;
  switch (op) {
    case 'gt': return current > expected;
    case 'gte': return current >= expected;
    case 'lt': return current < expected;
    case 'lte': return current <= expected;
    default: return true;
  }
}

/** 章节条件与题目条件是 AND：章节不满足整节隐藏。
 *
 * 与后端 `visible_questions` 保持同一套语义：可见性要迭代到稳定。
 * 条件可以链式引用（Q3 依赖 Q2，而 Q2 被 Q1 隐藏）；只看原始 answers
 * 会让 Q3 留在界面上，提交后又被后端裁掉，前后端口径不一致。
 */
export function visibleQuestions(
  questions: SurveyQuestion[],
  sections: SurveySection[] | undefined,
  answers: SurveyAnswers,
): SurveyQuestion[] {
  const sectionById = new Map(
    (sections || []).filter((s) => s.id).map((s) => [s.id, s]),
  );
  let currentIds = new Set(questions.map((q) => q.id));
  let result = questions;

  for (let pass = 0; pass <= questions.length; pass += 1) {
    const restricted: SurveyAnswers = {};
    for (const [qid, value] of Object.entries(answers)) {
      if (currentIds.has(qid)) restricted[qid] = value;
    }
    const visible = questions.filter((q) => {
      const section = q.section_id ? sectionById.get(q.section_id) : undefined;
      if (section && !evalCondition(section.condition, restricted)) return false;
      if (q.condition && !evalCondition(q.condition, restricted)) return false;
      return true;
    });
    result = visible;
    const nextIds = new Set(visible.map((q) => q.id));
    const stable = nextIds.size === currentIds.size
      && [...nextIds].every((id) => currentIds.has(id));
    if (stable) break;
    currentIds = nextIds;
  }

  return result;
}

/** 题组抬头（如 F9，下辖 F9a/F9b/F9c）：只渲染成分段标题，不算题目。 */
export function isGroupHeading(q: SurveyQuestion): boolean {
  return Boolean(q.is_group_heading);
}

export function isAnswered(q: SurveyQuestion, answers: SurveyAnswers): boolean {
  if (isGroupHeading(q)) return false;
  const value = answers[q.id];
  if (isEmpty(value)) return false;
  if (q.type === 'matrix') {
    const rows = q.rows || [];
    const record = (value || {}) as Record<string, string>;
    return rows.length > 0 && rows.every((row) => !isEmpty(record[row.value]));
  }
  return true;
}

export function completion(
  questions: SurveyQuestion[],
  sections: SurveySection[] | undefined,
  answers: SurveyAnswers,
): [number, number] {
  // 抬头不计入分母，否则进度永远到不了 100%
  const active = visibleQuestions(questions, sections, answers).filter((q) => !isGroupHeading(q));
  const answered = active.filter((q) => isAnswered(q, answers)).length;
  return [answered, active.length];
}

/** 必答题未答的题号列表。 */
export function missingRequired(
  questions: SurveyQuestion[],
  sections: SurveySection[] | undefined,
  answers: SurveyAnswers,
): SurveyQuestion[] {
  return visibleQuestions(questions, sections, answers)
    .filter((q) => !isGroupHeading(q) && q.required && !isAnswered(q, answers));
}

/** 按章节分组，保持原顺序；用于填写页的段落式布局。 */
export function groupBySection(
  questions: SurveyQuestion[],
  sections: SurveySection[] | undefined,
): Array<{ section: SurveySection | null; questions: SurveyQuestion[] }> {
  const list = sections || [];
  const known = new Set(list.map((s) => s.id));
  const buckets: Array<{ section: SurveySection | null; questions: SurveyQuestion[] }> = [];
  const index = new Map<string, number>();

  for (const q of questions) {
    const sectionId = q.section_id && known.has(q.section_id) ? q.section_id : '__none__';
    if (!index.has(sectionId)) {
      const section = sectionId === '__none__'
        ? null
        : list.find((s) => s.id === sectionId) || null;
      index.set(sectionId, buckets.length);
      buckets.push({ section, questions: [] });
    }
    buckets[index.get(sectionId)!].questions.push(q);
  }
  return buckets;
}
