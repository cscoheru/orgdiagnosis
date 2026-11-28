'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import QuestionRenderer from './QuestionRenderer';
import { completion, groupBySection, missingRequired, visibleQuestions } from './conditions';
import type {
  SurveyAnswers,
  SurveyIdentityField,
  SurveyQuestion,
  SurveySection,
} from '@/types/survey';

interface Props {
  title: string;
  description?: string;
  deadline?: string | null;
  sections: SurveySection[];
  questions: SurveyQuestion[];
  identityFields?: SurveyIdentityField[];
  initialAnswers?: SurveyAnswers;
  initialIdentity?: Record<string, string>;
  draftKey?: string;
  onSubmit: (answers: SurveyAnswers, identity: Record<string, string>) => Promise<void>;
  onDraft?: (answers: SurveyAnswers) => void;
}

export default function SurveyFillForm({
  title, description, deadline, sections, questions,
  identityFields = [], initialAnswers, initialIdentity, draftKey, onSubmit, onDraft,
}: Props) {
  const [answers, setAnswers] = useState<SurveyAnswers>(() => {
    if (initialAnswers && Object.keys(initialAnswers).length > 0) return initialAnswers;
    if (!draftKey || typeof window === 'undefined') return {};
    try {
      const raw = localStorage.getItem(draftKey);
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
  const restoredRef = useRef(false);

  useEffect(() => {
    if (!draftKey || restoredRef.current) return;
    restoredRef.current = true;
    try {
      const raw = localStorage.getItem(draftKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed?.id) setIdentity((prev) => ({ ...prev, ...parsed.id }));
      }
    } catch { /* ignore */ }
  }, [draftKey]);

  useEffect(() => {
    if (!draftKey || typeof window === 'undefined') return;
    try {
      localStorage.setItem(draftKey, JSON.stringify({ answers, id: identity, savedAt: Date.now() }));
    } catch { /* 隐私模式下 localStorage 可能不可用 */ }
    onDraft?.(answers);
  }, [answers, identity, draftKey, onDraft]);

  const active = useMemo(() => visibleQuestions(questions, sections, answers), [questions, sections, answers]);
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
  const blocks = groupBySection(active, sections);

  const setAnswer = (qid: string, value: SurveyAnswers[string]) => {
    setAnswers((prev) => ({ ...prev, [qid]: value }));
  };

  const handleSubmit = async () => {
    setTouchedSubmit(true);
    if (missing.length > 0) {
      const first = missing[0];
      document.getElementById(`q-${first.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      setError(`还有 ${missing.length} 题必答未完成`);
      return;
    }
    if (missingIdentity.length > 0) {
      document
        .getElementById(`identity-${missingIdentity[0].id}`)
        ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      setError(`请补充：${missingIdentity.map((field) => field.label).join('、')}`);
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await onSubmit(answers, identity);
      if (draftKey && typeof window !== 'undefined') localStorage.removeItem(draftKey);
    } catch (e) {
      setError(e instanceof Error ? e.message : '提交失败，请稍后重试');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="max-w-2xl mx-auto px-4 py-6 space-y-4">
        <div className="bg-white rounded-2xl shadow-sm p-5">
          <h1 className="text-lg font-bold text-gray-900">{title}</h1>
          {description && (
            <p className="text-sm text-gray-500 mt-1 whitespace-pre-line leading-relaxed">{description}</p>
          )}
          <p className="text-xs text-gray-400 mt-2">
            已答 {answered}/{total} 题
            {deadline ? ` · 截止 ${deadline}` : ''}
          </p>
          <div className="h-2 bg-gray-100 rounded-full overflow-hidden mt-3">
            <div
              className="h-full bg-[#1C1C1C] rounded-full transition-all duration-300"
              style={{ width: `${Math.round(progress * 100)}%` }}
            />
          </div>
        </div>

        {error && (
          <div className="bg-red-50 border border-red-200 rounded-xl p-3 text-sm text-red-700">{error}</div>
        )}

        {blocks.map(({ section, questions: blockQuestions }, blockIndex) => (
          <section key={section?.id || `block-${blockIndex}`} className="space-y-3">
            {section && (
              <div className="pt-2">
                <h2 className="text-sm font-semibold text-gray-900">{section.title}</h2>
                {section.description && (
                  <p className="text-xs text-gray-500 mt-1 whitespace-pre-line">{section.description}</p>
                )}
              </div>
            )}
            {(() => {
              // 抬头不占题号，否则抬头之后的题会跳号（F9 标题后直接跳到 5）
              const numberById = new Map<string, number>();
              let shown = 0;
              for (const q of blockQuestions) {
                if (!q.is_group_heading) numberById.set(q.id, (shown += 1));
              }
              return blockQuestions.map((q) =>
                // 题组抬头：渲染成分段标题，不给填答控件（它没有选项，也没有答案）
                q.is_group_heading ? (
                  <div key={q.id} className="pt-4">
                    <h3 className="text-sm font-semibold text-gray-900">{q.title}</h3>
                    {q.description && (
                      <p className="text-xs text-gray-500 mt-1 whitespace-pre-line">{q.description}</p>
                    )}
                  </div>
                ) : (
                  <QuestionRenderer
                    key={q.id}
                    question={q}
                    index={numberById.get(q.id) ?? 0}
                    value={answers[q.id]}
                    error={touchedSubmit && missingIds.has(q.id)}
                    onChange={(value) => setAnswer(q.id, value)}
                  />
                ),
              );
            })()}
          </section>
        ))}

        {identityFields.length > 0 && (
          <div className="bg-white rounded-2xl shadow-sm p-5 space-y-3">
            <h2 className="text-sm font-semibold text-gray-900">最后一步：补充信息</h2>
            <p className="text-xs text-gray-500">
              仅用于分组统计，不会与您的具体回答对应呈现。
            </p>
            {identityFields.map((field) => (
              <label
                key={field.id}
                id={`identity-${field.id}`}
                className={`block rounded-lg px-2 py-1 -mx-2 ${
                  touchedSubmit && missingIdentityIds.has(field.id) ? 'bg-red-50 ring-1 ring-red-200' : ''
                }`}
              >
                <span className="text-xs text-gray-600">
                  {field.label}
                  {field.required && <span className="text-[#B23A2E] ml-0.5">*</span>}
                </span>
                {field.options && field.options.length > 0 ? (
                  <select
                    value={identity[field.id] || ''}
                    onChange={(e) => setIdentity((prev) => ({ ...prev, [field.id]: e.target.value }))}
                    className="mt-1 w-full text-sm border border-gray-200 rounded-lg px-3 py-2 bg-white"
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
                    className="mt-1 w-full text-sm border border-gray-200 rounded-lg px-3 py-2"
                  />
                )}
              </label>
            ))}
          </div>
        )}

        <div className="flex items-center justify-between pb-8">
          <span className="text-xs text-gray-400">
            {missing.length > 0
              ? `还有 ${missing.length} 题必答`
              : missingIdentity.length > 0
                ? `还需补充 ${missingIdentity.length} 项信息`
                : '已完成，可以提交'}
          </span>
          <button
            onClick={handleSubmit}
            disabled={submitting}
            className="px-6 py-2.5 text-sm bg-[#1C1C1C] text-white rounded-lg hover:bg-black disabled:opacity-50"
          >
            {submitting ? '提交中…' : '提交问卷'}
          </button>
        </div>
      </div>
    </div>
  );
}
