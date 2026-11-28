'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import QuestionRenderer, { ChoiceList } from './QuestionRenderer';
import { isAnswered, isEmpty, visibleQuestions } from './conditions';
import type {
  QuestionRow,
  SurveyAnswers,
  SurveyIdentityField,
  SurveyNumbering,
  SurveyQuestion,
  SurveySection,
} from '@/types/survey';

interface Props {
  title: string;
  description?: string;
  deadline?: string | null;
  sections: SurveySection[];
  questions: SurveyQuestion[];
  /** 题号口径：sequential=本卷连续编号，original=保留导入时的 A1/F9a */
  numbering?: SurveyNumbering;
  identityFields?: SurveyIdentityField[];
  initialAnswers?: SurveyAnswers;
  initialIdentity?: Record<string, string>;
  draftKey?: string;
  /** 匿名共享链接用 localStorage：同一台手机可断点续答 */
  draftStorage?: 'local' | 'session';
  onSubmit: (answers: SurveyAnswers, identity: Record<string, string>) => Promise<void>;
  onDraft?: (answers: SurveyAnswers) => void;
}

type Step =
  | { kind: 'question'; question: SurveyQuestion }
  | {
      kind: 'matrixRow';
      question: SurveyQuestion;
      row: QuestionRow;
      rowIndex: number;
      rowCount: number;
    };

/**
 * 手机优先的「一屏一题」填写页。
 *
 * 设计约束（来自实际使用者反馈）：
 * 1. 一屏只展示一题；矩阵题按行拆开，每行单独一屏，题干每次随行出现；
 * 2. 答案写全称，不用 1/2/3 之类的编号代替；
 * 3. 题干 18px、选项 16px、点击区域 ≥ 44px；
 * 4. 必答题未答、多选题不足 2 项时不能进入下一题。
 */
export default function SurveyFillForm({
  title, description, deadline, sections, questions, numbering = 'sequential',
  identityFields = [], initialAnswers, initialIdentity, draftKey, draftStorage = 'local',
  onSubmit, onDraft,
}: Props) {
  const showOriginalNumber = numbering === 'original';
  const [answers, setAnswers] = useState<SurveyAnswers>(() => {
    if (initialAnswers && Object.keys(initialAnswers).length > 0) return initialAnswers;
    if (!draftKey) return {};
    try {
      const store = typeof window === 'undefined'
        ? null
        : draftStorage === 'session' ? window.sessionStorage : window.localStorage;
      const raw = store?.getItem(draftKey);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return (parsed?.answers as SurveyAnswers) || {};
    } catch {
      return {};
    }
  });
  const [identity, setIdentity] = useState<Record<string, string>>(initialIdentity || {});
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stepError, setStepError] = useState<string | null>(null);
  const [touchedSubmit, setTouchedSubmit] = useState(false);
  const [step, setStep] = useState(0);
  const restoredRef = useRef(false);
  const jumpedRef = useRef(false);
  const topRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!draftKey || restoredRef.current) return;
    restoredRef.current = true;
    try {
      const store = draftStorage === 'session' ? window.sessionStorage : window.localStorage;
      const raw = store.getItem(draftKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed?.id) setIdentity((prev) => ({ ...prev, ...parsed.id }));
      }
    } catch { /* ignore */ }
  }, [draftKey, draftStorage]);

  useEffect(() => {
    if (!draftKey) return;
    try {
      const store = draftStorage === 'session' ? window.sessionStorage : window.localStorage;
      store.setItem(draftKey, JSON.stringify({ answers, id: identity, savedAt: Date.now() }));
    } catch { /* 隐私模式下 storage 可能不可用 */ }
    onDraft?.(answers);
  }, [answers, identity, draftKey, draftStorage, onDraft]);

  const active = useMemo(() => visibleQuestions(questions, sections, answers), [questions, sections, answers]);

  // 矩阵题按行拆成独立步骤：一屏一行，题干每次出现，选项写全称。
  const steps = useMemo(() => {
    const list: Step[] = [];
    for (const question of active) {
      if (question.is_group_heading) continue;
      const rows = question.type === 'matrix' ? (question.rows || []) : [];
      if (rows.length > 0) {
        rows.forEach((row, rowIndex) => {
          list.push({ kind: 'matrixRow', question, row, rowIndex, rowCount: rows.length });
        });
      } else {
        list.push({ kind: 'question', question });
      }
    }
    return list;
  }, [active]);

  const stepAnswered = (item: Step): boolean => {
    if (item.kind === 'matrixRow') {
      const value = answers[item.question.id];
      if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
      return !isEmpty((value as Record<string, string>)[item.row.value]);
    }
    return isAnswered(item.question, answers);
  };

  const stepIssue = (item: Step): string | null => {
    const question = item.question;
    const value = answers[question.id];
    const multiCount = question.type === 'multi' && Array.isArray(value) ? value.length : 0;
    // 多选题默认至少 2 项；「最多选 1 项」的题自动放宽，避免无解。
    const defaultMin = question.max_select !== undefined && question.max_select < 2 ? 1 : 2;
    const minSelect = question.type === 'multi'
      ? Number(question.min_select ?? defaultMin)
      : 0;

    if (question.type === 'multi' && multiCount > 0 && multiCount < minSelect) {
      return `至少选择 ${minSelect} 项`;
    }
    if (question.required && !stepAnswered(item)) {
      return question.type === 'text' ? '请填写后继续' : '请选择后继续';
    }
    return null;
  };

  const answeredSteps = steps.filter(stepAnswered).length;
  const progress = steps.length > 0 ? answeredSteps / steps.length : 0;
  const invalidSteps = steps
    .map((item, index) => ({ item, index, issue: stepIssue(item) }))
    .filter((entry) => entry.issue);

  // 必答的身份字段（部门/岗位等）也是提交门槛：后端 validate_answers 会拒。
  const missingIdentity = identityFields.filter(
    (field) => field.required && !(identity[field.id] || '').trim(),
  );
  const missingIdentityIds = new Set(missingIdentity.map((field) => field.id));

  const hasIdentityStep = identityFields.length > 0;
  const identityStepIndex = steps.length;
  const stepCount = steps.length + (hasIdentityStep ? 1 : 0);
  // 渲染先用夹紧后的步骤：条件隐藏题会让步骤数变小，等 effect 再纠正会闪一帧错误页。
  const safeStep = Math.max(0, Math.min(step, Math.max(stepCount - 1, 0)));
  const isIdentityStep = hasIdentityStep && safeStep >= identityStepIndex;
  const currentStep = isIdentityStep ? undefined : steps[safeStep];
  const currentQuestion = currentStep?.question;

  useEffect(() => {
    if (stepCount > 0 && step > stepCount - 1) setStep(stepCount - 1);
  }, [stepCount, step]);

  // 恢复草稿后直接跳到第一道未答的步骤；全部答完则到最后一步（身份信息或提交）。
  useEffect(() => {
    if (jumpedRef.current || steps.length === 0) return;
    jumpedRef.current = true;
    const firstUnanswered = steps.findIndex((item) => !stepAnswered(item));
    if (firstUnanswered > 0) setStep(firstUnanswered);
    else if (firstUnanswered < 0 && hasIdentityStep) setStep(identityStepIndex);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [steps, answers, hasIdentityStep, identityStepIndex]);

  useEffect(() => {
    topRef.current?.scrollIntoView({ block: 'start' });
  }, [safeStep]);

  // 每题所属章节 + 最近的题组抬头，用于在题干上方展示上下文。
  const contextById = useMemo(() => {
    const map = new Map<string, { section?: SurveySection; heading?: SurveyQuestion }>();
    const sectionById = new Map(sections.map((section) => [section.id, section]));
    let currentSection: SurveySection | undefined;
    let currentHeading: SurveyQuestion | undefined;
    for (const q of active) {
      const section = q.section_id ? sectionById.get(q.section_id) : undefined;
      if (!q.section_id) {
        currentSection = undefined;
      } else if (section && section.id !== currentSection?.id) {
        currentSection = section;
        currentHeading = undefined;
      }
      if (q.is_group_heading) {
        currentHeading = q;
        continue;
      }
      map.set(q.id, { section: currentSection, heading: currentHeading });
    }
    return map;
  }, [active, sections]);

  const setAnswer = (qid: string, value: SurveyAnswers[string]) => {
    setAnswers((prev) => ({ ...prev, [qid]: value }));
    setStepError(null);
    setError(null);
  };

  const goTo = (next: number) => {
    setError(null);
    setStepError(null);
    setStep(Math.max(0, Math.min(next, Math.max(stepCount - 1, 0))));
  };

  const handleSubmit = async () => {
    setTouchedSubmit(true);
    if (invalidSteps.length > 0) {
      const first = invalidSteps[0];
      setStep(first.index);
      setStepError(first.issue);
      setError(`还有 ${invalidSteps.length} 项未完成`);
      return;
    }
    if (missingIdentity.length > 0) {
      if (hasIdentityStep) setStep(identityStepIndex);
      setError(`请补充：${missingIdentity.map((field) => field.label).join('、')}`);
      return;
    }
    setSubmitting(true);
    setError(null);
    setStepError(null);
    try {
      await onSubmit(answers, identity);
      if (draftKey) {
        const store = draftStorage === 'session' ? window.sessionStorage : window.localStorage;
        store.removeItem(draftKey);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : '提交失败，请稍后重试');
    } finally {
      setSubmitting(false);
    }
  };

  const handleNext = () => {
    if (isIdentityStep) {
      void handleSubmit();
      return;
    }
    const issue = currentStep ? stepIssue(currentStep) : null;
    if (issue) {
      setTouchedSubmit(true);
      setStepError(issue);
      return;
    }
    if (safeStep >= steps.length - 1) {
      // 还有身份信息步骤时先进入补充信息，不能直接提交。
      if (hasIdentityStep) {
        goTo(identityStepIndex);
        return;
      }
      void handleSubmit();
      return;
    }
    goTo(safeStep + 1);
  };

  const isLastQuestion = !hasIdentityStep && safeStep === steps.length - 1;
  const footerLabel = isIdentityStep || isLastQuestion
    ? (submitting ? '提交中…' : '提交问卷')
    : (hasIdentityStep && safeStep === steps.length - 1 ? '下一步' : '下一题');

  const meta = currentQuestion ? contextById.get(currentQuestion.id) : undefined;
  const numberLabel = currentStep && !showOriginalNumber ? String(safeStep + 1) : undefined;
  const matrixValue = currentStep?.kind === 'matrixRow'
    ? ((answers[currentStep.question.id] || {}) as Record<string, string>)
    : {};
  const hasStepError = Boolean(stepError);

  return (
    <div className="min-h-[100dvh] bg-gray-50 flex flex-col">
      <div ref={topRef} />

      {/* 顶部：标题 + 进度。始终可见，填答人随时知道还剩多少。 */}
      <header className="sticky top-0 z-10 bg-gray-50/95 backdrop-blur border-b border-gray-100">
        <div className="max-w-2xl mx-auto px-4 pt-3 pb-2">
          <div className="flex items-baseline justify-between gap-3">
            <h1 className="text-sm font-bold text-gray-900 truncate min-w-0">{title}</h1>
            <span className="text-xs text-gray-500 flex-shrink-0">
              {isIdentityStep
                ? '最后一步'
                : `${Math.min(safeStep + 1, steps.length)} / ${steps.length}`}
            </span>
          </div>
          <div className="h-1.5 bg-gray-200 rounded-full overflow-hidden mt-2">
            <div
              className="h-full bg-[#1C1C1C] rounded-full transition-all duration-300"
              style={{ width: `${Math.round(progress * 100)}%` }}
            />
          </div>
          {description && safeStep === 0 && (
            <details className="mt-1">
              <summary className="text-[11px] text-gray-500 cursor-pointer select-none">
                问卷说明{deadline ? ` · 截止 ${deadline}` : ''}
              </summary>
              <p className="text-sm text-gray-600 mt-1 whitespace-pre-line leading-relaxed">
                {description}
              </p>
            </details>
          )}
          {!description && deadline && safeStep === 0 && (
            <p className="text-[11px] text-gray-400 mt-1">截止 {deadline}</p>
          )}
        </div>
      </header>

      {/* 题目区：一屏一题。题干与全部选项都在这块里，不做内部滚动。 */}
      <main className="flex-1 w-full max-w-2xl mx-auto px-4 py-1 flex flex-col justify-center">
        {error && (
          <div className="bg-red-50 border border-red-200 rounded-xl px-4 py-3 text-sm text-red-700 mb-3">
            {error}
          </div>
        )}

        {isIdentityStep ? (
          <div className="bg-white rounded-2xl shadow-sm p-5">
            <h2 className="text-lg font-semibold text-gray-900">最后一步：补充信息</h2>
            <p className="text-sm text-gray-500 mt-1">
              仅用于分组统计，不会与您的具体回答对应呈现。
            </p>
            <div className="mt-4 space-y-4">
              {identityFields.map((field) => (
                <label
                  key={field.id}
                  id={`identity-${field.id}`}
                  className={`block rounded-xl px-3 py-2 -mx-3 ${
                    touchedSubmit && missingIdentityIds.has(field.id)
                      ? 'bg-red-50 ring-1 ring-red-200'
                      : ''
                  }`}
                >
                  <span className="text-sm text-gray-700">
                    {field.label}
                    {field.required && <span className="text-[#B23A2E] ml-0.5">*</span>}
                  </span>
                  {field.options && field.options.length > 0 ? (
                    <select
                      value={identity[field.id] || ''}
                      onChange={(e) => setIdentity((prev) => ({ ...prev, [field.id]: e.target.value }))}
                      className="mt-1.5 w-full text-base border border-gray-200 rounded-xl px-3 py-3 bg-white"
                    >
                      <option value="">请选择</option>
                      {field.options.map((option) => (
                        <option key={option} value={option}>{option}</option>
                      ))}
                    </select>
                  ) : (
                    <input
                      value={identity[field.id] || ''}
                      onChange={(e) => setIdentity((prev) => ({ ...prev, [field.id]: e.target.value }))}
                      className="mt-1.5 w-full text-base border border-gray-200 rounded-xl px-3 py-3"
                    />
                  )}
                </label>
              ))}
            </div>
          </div>
        ) : currentStep ? (
          <div>
            {meta?.section && (
              <div className="mb-1">
                <p className="text-sm font-medium text-gray-500">{meta.section.title}</p>
                {meta.section.description && (
                  <p className="text-sm text-gray-500 mt-0.5 whitespace-pre-line leading-relaxed">
                    {meta.section.description}
                  </p>
                )}
              </div>
            )}
            {meta?.heading && (
              <div className="mb-1">
                <p className="text-base font-semibold text-gray-800">{meta.heading.title}</p>
                {meta.heading.description && (
                  <p className="text-sm text-gray-500 mt-0.5 whitespace-pre-line leading-relaxed">
                    {meta.heading.description}
                  </p>
                )}
              </div>
            )}

            {currentStep.kind === 'matrixRow' ? (
              <div
                className={`bg-white rounded-2xl shadow-sm p-3 border-2 transition-colors ${
                  hasStepError ? 'border-[#B23A2E]' : 'border-transparent'
                }`}
              >
                <p className="text-sm text-gray-500 leading-relaxed mb-2">
                  {showOriginalNumber && (
                    <span className="text-xs font-mono text-gray-400 mr-1">{currentStep.question.id}</span>
                  )}
                  {numberLabel && <span className="text-gray-400 mr-1">{numberLabel}.</span>}
                  {currentStep.question.title}
                  {currentStep.question.required && <span className="text-[#B23A2E] ml-1">*</span>}
                </p>
                {currentStep.question.description && (
                  <p className="text-sm text-gray-500 mb-2 whitespace-pre-line leading-relaxed">
                    {currentStep.question.description}
                  </p>
                )}
                <div className="flex items-baseline justify-between gap-2 mb-2">
                  <h3 className="text-base font-semibold text-gray-900 leading-snug">
                    {currentStep.row.label}
                  </h3>
                  <span className="text-xs text-gray-400 flex-shrink-0">
                    {currentStep.rowIndex + 1}/{currentStep.rowCount}
                  </span>
                </div>
                <ChoiceList
                  options={currentStep.question.columns || []}
                  value={matrixValue[currentStep.row.value] || ''}
                  onSelect={(value) => setAnswer(currentStep.question.id, {
                    ...matrixValue,
                    [currentStep.row.value]: value,
                  })}
                />
              </div>
            ) : (
              <QuestionRenderer
                question={currentStep.question}
                numberLabel={numberLabel}
                showIdBadge={showOriginalNumber}
                value={answers[currentStep.question.id]}
                error={hasStepError}
                onChange={(value) => setAnswer(currentStep.question.id, value)}
              />
            )}

            {stepError && (
              <p className="text-sm text-[#B23A2E] mt-2 pl-1">{stepError}</p>
            )}
          </div>
        ) : (
          <div className="bg-white rounded-2xl shadow-sm p-6 text-center text-sm text-gray-500">
            这份问卷还没有题目。
          </div>
        )}
      </main>

      {/* 底部导航：单手可及，避开 iPhone 安全区。 */}
      <footer className="sticky bottom-0 bg-gray-50/95 backdrop-blur border-t border-gray-100">
        <div className="max-w-2xl mx-auto px-4 py-1.5 pb-[calc(0.375rem+env(safe-area-inset-bottom))] flex items-center gap-3">
          <button
            type="button"
            onClick={() => goTo(safeStep - 1)}
            disabled={safeStep === 0 || submitting}
            className="px-4 py-2.5 text-sm border border-gray-200 rounded-xl text-gray-600 disabled:opacity-30"
          >
            上一题
          </button>
          <div className="flex-1 text-center text-xs text-gray-400">
            {stepError
              ? stepError
              : invalidSteps.length > 0
                ? `还有 ${invalidSteps.length} 项未完成`
                : missingIdentity.length > 0
                  ? `还需补充 ${missingIdentity.length} 项信息`
                  : '已完成，可以提交'}
          </div>
          <button
            type="button"
            onClick={handleNext}
            disabled={submitting || stepCount === 0}
            className="px-5 py-2.5 text-sm font-medium bg-[#1C1C1C] text-white rounded-xl hover:bg-black disabled:opacity-50"
          >
            {footerLabel}
          </button>
        </div>
      </footer>
    </div>
  );
}
