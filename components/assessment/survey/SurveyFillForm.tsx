'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import QuestionRenderer from './QuestionRenderer';
import { completion, isAnswered, missingRequired, visibleQuestions } from './conditions';
import type {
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
  /** 匿名共享链接用 sessionStorage：同一台共用设备上，后一个人不会看到前一个人的草稿 */
  draftStorage?: 'local' | 'session';
  onSubmit: (answers: SurveyAnswers, identity: Record<string, string>) => Promise<void>;
  onDraft?: (answers: SurveyAnswers) => void;
}

/**
 * 手机优先的「一屏一题」填写页。
 *
 * 设计约束（来自实际使用者反馈）：
 * 1. 一次只展示一题，题目和全部选项要在同一屏内，不能靠上下滚动才发现选项；
 * 2. 文字要大：题干 18px、选项 16px，点击区域 ≥ 44px；
 * 3. 矩阵题不能左右滚动：列标题改为上方图例，行内只放编号按钮；
 * 4. 题干很多（最多 8 个选项）时自动收紧行高，保证仍然一屏放下。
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
  // 题组抬头不是题目：不进步骤、不占号，只作为下一题的上下文标题。
  const stepQuestions = useMemo(() => active.filter((q) => !q.is_group_heading), [active]);

  const [answered, total] = completion(questions, sections, answers);
  const missing = missingRequired(questions, sections, answers);
  const missingIds = new Set(missing.map((q) => q.id));
  // 必答的身份字段（部门/岗位等）也是提交门槛：后端 validate_answers 会拒，
  // 前端不查的话用户填完几十题才在提交时吃一个报错。
  const missingIdentity = identityFields.filter(
    (field) => field.required && !(identity[field.id] || '').trim(),
  );
  const missingIdentityIds = new Set(missingIdentity.map((field) => field.id));
  const progress = total > 0 ? answered / total : 0;

  // 题号在整份问卷里连续：分节各自从 1 开始会出现重复题号，「第 3 题」不再唯一。
  // 抬头不占号；被条件隐藏的题也不占号，编号随可见题顺延（与进度条同一口径）。
  const numberById = useMemo(() => {
    const map = new Map<string, number>();
    if (showOriginalNumber) return map;
    let shown = 0;
    for (const q of active) {
      if (!q.is_group_heading) map.set(q.id, (shown += 1));
    }
    return map;
  }, [active, showOriginalNumber]);

  // 每题所属章节 + 最近的题组抬头，用于在题干上方展示上下文。
  const contextById = useMemo(() => {
    const map = new Map<string, { section?: SurveySection; heading?: SurveyQuestion }>();
    const sectionById = new Map(sections.map((section) => [section.id, section]));
    let currentSection: SurveySection | undefined;
    let currentHeading: SurveyQuestion | undefined;
    for (const q of active) {
      const section = q.section_id ? sectionById.get(q.section_id) : undefined;
      if (!q.section_id) {
        // 没有 section_id 的题不属于任何章节，不能沿用上一题的章节标题。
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

  const identityStepIndex = stepQuestions.length;
  const hasIdentityStep = identityFields.length > 0;
  const stepCount = stepQuestions.length + (hasIdentityStep ? 1 : 0);
  // 渲染先用夹紧后的步骤：条件隐藏题会让 stepCount 变小，等 effect 再纠正会闪一帧错误页。
  const safeStep = Math.max(0, Math.min(step, Math.max(stepCount - 1, 0)));
  const isIdentityStep = hasIdentityStep && safeStep >= identityStepIndex;
  const currentQuestion = isIdentityStep ? undefined : stepQuestions[safeStep];

  // 分支变化可能把当前题隐藏掉：把步骤夹回有效范围，避免停在空白页。
  useEffect(() => {
    if (stepCount > 0 && step > stepCount - 1) setStep(stepCount - 1);
  }, [stepCount, step]);

  // 恢复草稿后直接跳到第一道未答题；全部答完则直接到最后一步（身份信息或提交）。
  useEffect(() => {
    if (jumpedRef.current || stepQuestions.length === 0) return;
    jumpedRef.current = true;
    const firstUnanswered = stepQuestions.findIndex((q) => !isAnswered(q, answers));
    if (firstUnanswered > 0) setStep(firstUnanswered);
    else if (firstUnanswered < 0 && hasIdentityStep) setStep(identityStepIndex);
  }, [stepQuestions, answers, hasIdentityStep, identityStepIndex]);

  useEffect(() => {
    topRef.current?.scrollIntoView({ block: 'start' });
  }, [safeStep]);

  const setAnswer = (qid: string, value: SurveyAnswers[string]) => {
    setAnswers((prev) => ({ ...prev, [qid]: value }));
  };

  const goTo = (next: number) => {
    setError(null);
    setStep(Math.max(0, Math.min(next, Math.max(stepCount - 1, 0))));
  };

  const handleSubmit = async () => {
    setTouchedSubmit(true);
    if (missing.length > 0) {
      const index = stepQuestions.findIndex((q) => q.id === missing[0].id);
      if (index >= 0) setStep(index);
      setError(`还有 ${missing.length} 题必答未完成`);
      return;
    }
    if (missingIdentity.length > 0) {
      if (hasIdentityStep) setStep(identityStepIndex);
      setError(`请补充：${missingIdentity.map((field) => field.label).join('、')}`);
      return;
    }
    setSubmitting(true);
    setError(null);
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

  const isLastQuestion = !hasIdentityStep && safeStep === stepQuestions.length - 1;
  const footerLabel = isIdentityStep || isLastQuestion
    ? (submitting ? '提交中…' : '提交问卷')
    : '下一题';

  const meta = currentQuestion ? contextById.get(currentQuestion.id) : undefined;
  const numberLabel = currentQuestion ? numberById.get(currentQuestion.id) : undefined;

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
                : `${Math.min(safeStep + 1, stepQuestions.length)} / ${stepQuestions.length}`}
            </span>
          </div>
          <div className="h-1.5 bg-gray-200 rounded-full overflow-hidden mt-2">
            <div
              className="h-full bg-[#1C1C1C] rounded-full transition-all duration-300"
              style={{ width: `${Math.round(progress * 100)}%` }}
            />
          </div>
          <div className="flex items-center justify-between mt-1">
            <span className="text-[11px] text-gray-400">
              已答 {answered}/{total} 题
              {deadline ? ` · 截止 ${deadline}` : ''}
            </span>
          </div>
          {description && safeStep === 0 && (
            <details className="mt-1.5">
              <summary className="text-[11px] text-gray-500 cursor-pointer select-none">问卷说明</summary>
              <p className="text-sm text-gray-600 mt-1 whitespace-pre-line leading-relaxed">
                {description}
              </p>
            </details>
          )}
        </div>
      </header>

      {/* 题目区：一屏一题。题干与全部选项都在这块里，不做内部滚动。 */}
      <main className="flex-1 w-full max-w-2xl mx-auto px-4 py-2 flex flex-col justify-center">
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
        ) : currentQuestion ? (
          <div>
            {meta?.section && (
              <div className="mb-2">
                <p className="text-sm font-medium text-gray-500">{meta.section.title}</p>
                {meta.section.description && (
                  <p className="text-sm text-gray-500 mt-0.5 whitespace-pre-line leading-relaxed">
                    {meta.section.description}
                  </p>
                )}
              </div>
            )}
            {meta?.heading && (
              <div className="mb-2">
                <p className="text-base font-semibold text-gray-800">{meta.heading.title}</p>
                {meta.heading.description && (
                  <p className="text-sm text-gray-500 mt-0.5 whitespace-pre-line leading-relaxed">
                    {meta.heading.description}
                  </p>
                )}
              </div>
            )}
            <QuestionRenderer
              question={currentQuestion}
              // 原题号模式下不编号，题号就是题目自带的 id（由 showIdBadge 渲染）
              numberLabel={numberLabel === undefined ? undefined : String(numberLabel)}
              showIdBadge={showOriginalNumber}
              value={answers[currentQuestion.id]}
              error={touchedSubmit && missingIds.has(currentQuestion.id)}
              onChange={(value) => setAnswer(currentQuestion.id, value)}
            />
          </div>
        ) : (
          <div className="bg-white rounded-2xl shadow-sm p-6 text-center text-sm text-gray-500">
            这份问卷还没有题目。
          </div>
        )}
      </main>

      {/* 底部导航：单手可及，避开 iPhone 安全区。 */}
      <footer className="sticky bottom-0 bg-gray-50/95 backdrop-blur border-t border-gray-100">
        <div className="max-w-2xl mx-auto px-4 py-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))] flex items-center gap-3">
          <button
            type="button"
            onClick={() => goTo(safeStep - 1)}
            disabled={safeStep === 0 || submitting}
            className="px-4 py-2.5 text-sm border border-gray-200 rounded-xl text-gray-600 disabled:opacity-30"
          >
            上一题
          </button>
          <div className="flex-1 text-center text-xs text-gray-400">
            {missing.length > 0
              ? `还有 ${missing.length} 题必答`
              : missingIdentity.length > 0
                ? `还需补充 ${missingIdentity.length} 项信息`
                : '已完成，可以提交'}
          </div>
          <button
            type="button"
            onClick={() => (isIdentityStep || isLastQuestion ? handleSubmit() : goTo(safeStep + 1))}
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
