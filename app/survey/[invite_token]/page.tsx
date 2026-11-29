'use client';

import { useState, useEffect, useCallback } from 'react';
import { useParams } from 'next/navigation';
import { getPublicSurvey, savePublicProgress, submitPublicSurvey } from '@/lib/api/assessment-api';
import { submitNamedSurvey } from '@/lib/api/survey-tools-api';
import SurveyFillForm from '@/components/assessment/survey/SurveyFillForm';
import type { OPIQuestion } from '@/types/assessment';
import type { GenericPublicSurvey, SurveyAnswers, SurveyQuestion } from '@/types/survey';

const STORAGE_KEY = (token: string) => `survey_draft_${token}`;

export default function PublicSurveyPage() {
  const params = useParams();
  const inviteToken = params.invite_token as string;

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [surveyTitle, setSurveyTitle] = useState('');
  const [participantName, setParticipantName] = useState('');
  const [questions, setQuestions] = useState<OPIQuestion[]>([]);
  const [genericData, setGenericData] = useState<GenericPublicSurvey | null>(null);
  const [currentGroup, setCurrentGroup] = useState(0);
  const [responses, setResponses] = useState<Record<string, { most: number; least: number }>>({});
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [unansweredWarning, setUnansweredWarning] = useState<number[]>([]);
  const [restored, setRestored] = useState(false);

  const GROUP_SIZE = 5;

  // Load survey data on mount
  useEffect(() => {
    (async () => {
      try {
        const data = await getPublicSurvey(inviteToken);
        setSurveyTitle(data.survey.title);
        setParticipantName(data.participant.name);

        // 已提交过的个人链接直接显示完成页，不再让同一个人重复作答。
        if (data.participant.status === 'completed') {
          setSubmitted(true);
          return;
        }

        // 通用问卷（导入 DOCX 生成）走同一套填写组件，OPI 保持原来的五选二界面
        if (data.survey.template !== 'opi') {
          setGenericData({
            survey: {
              // 整体展开而不是逐字段列举：白名单漏一个字段（这里就漏过 numbering），
              // 设置就静默失效，而类型系统也不会报错。
              ...data.survey,
              description: data.survey.description || '',
              anonymous: Boolean(data.survey.anonymous),
              deadline: data.survey.deadline ?? null,
            },
            sections: data.sections || [],
            questions: (data.questions || []) as SurveyQuestion[],
            collect_identity: data.collect_identity || [],
          });
          return;
        }

        setQuestions((data.questions || []) as OPIQuestion[]);

        // Restore draft: prefer server, fallback to localStorage
        if (data.draft_answers && Object.keys(data.draft_answers).length > 0) {
          setResponses(data.draft_answers as Record<string, { most: number; least: number }>);
        } else {
          try {
            const raw = localStorage.getItem(STORAGE_KEY(inviteToken));
            if (raw) {
              const draft = JSON.parse(raw);
              if (draft.responses && Object.keys(draft.responses).length > 0) {
                setResponses(draft.responses);
                if (typeof draft.currentGroup === 'number') setCurrentGroup(draft.currentGroup);
              }
            }
          } catch { /* ignore */ }
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : '加载失败');
      } finally {
        setLoading(false);
        setRestored(true);
      }
    })();
  }, [inviteToken]);

  // Persist draft to localStorage
  const saveDraft = useCallback(() => {
    if (!restored) return;
    try {
      localStorage.setItem(STORAGE_KEY(inviteToken), JSON.stringify({
        responses,
        currentGroup,
        savedAt: Date.now(),
      }));
    } catch { /* ignore */ }
  }, [inviteToken, responses, currentGroup, restored]);

  useEffect(() => { saveDraft(); }, [saveDraft]);

  // Save progress to server on page change
  const saveToServer = useCallback(async () => {
    if (Object.keys(responses).length === 0) return;
    try {
      await savePublicProgress(inviteToken, responses);
    } catch { /* silently fail, localStorage is backup */ }
  }, [inviteToken, responses]);

  const totalGroups = questions.length;
  // 「答过」≠「答完」：只选“最像我”就会写进 responses，按 key 计数会把半答的题
  // 也算进去，提交按钮提前点亮、进度虚高。以 most/least 都已选为准。
  const incompleteIndices = questions
    .filter(q => {
      const r = responses[q.index];
      return !r || r.most === -1 || r.least === -1;
    })
    .map(q => q.index);
  const answeredCount = totalGroups - incompleteIndices.length;
  const progress = totalGroups > 0 ? answeredCount / totalGroups : 0;

  const handleSelect = (qIndex: number, type: 'most' | 'least', itemIndex: number) => {
    setResponses(prev => {
      const current = prev[qIndex] || { most: -1, least: -1 };
      const updated = { ...current, [type]: itemIndex };
      if (updated.most === updated.least && updated.most !== -1) return prev;
      return { ...prev, [qIndex]: updated };
    });
    if (unansweredWarning.includes(qIndex)) {
      setUnansweredWarning(prev => prev.filter(i => i !== qIndex));
    }
  };

  const checkCurrentPage = (): number[] => {
    const visible = questions.slice(currentGroup, currentGroup + GROUP_SIZE);
    return visible
      .filter(q => {
        const r = responses[q.index];
        return !r || r.most === -1 || r.least === -1;
      })
      .map(q => q.index);
  };

  const goNext = async () => {
    const missing = checkCurrentPage();
    if (missing.length > 0) {
      setUnansweredWarning(missing);
      return;
    }
    setUnansweredWarning([]);
    await saveToServer();
    setCurrentGroup(currentGroup + GROUP_SIZE);
  };

  const goPrev = () => {
    setUnansweredWarning([]);
    setCurrentGroup(Math.max(0, currentGroup - GROUP_SIZE));
  };

  const handleSubmit = async () => {
    if (incompleteIndices.length > 0) {
      setUnansweredWarning(incompleteIndices);
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await submitPublicSurvey(inviteToken, responses);
      localStorage.removeItem(STORAGE_KEY(inviteToken));
      setSubmitted(true);
    } catch (e) {
      setError('提交失败: ' + (e instanceof Error ? e.message : String(e)));
    } finally {
      setSubmitting(false);
    }
  };

  // Loading state
  if (loading) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center">
        <div className="w-6 h-6 border-2 border-blue-600 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  // Error state
  if (error && !questions.length) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center">
        <div className="bg-white rounded-2xl shadow-sm p-8 max-w-md text-center">
          <p className="text-red-600 text-sm">{error}</p>
        </div>
      </div>
    );
  }

  // Submitted state
  if (submitted) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center">
        <div className="bg-white rounded-2xl shadow-sm p-8 max-w-md text-center">
          <div className="text-4xl mb-4">&#10003;</div>
          <h2 className="text-xl font-bold text-gray-900 mb-2">提交成功</h2>
          <p className="text-sm text-gray-500">感谢 {participantName} 完成填写！</p>
          <p className="text-xs text-gray-400 mt-2">您可以关闭此页面</p>
        </div>
      </div>
    );
  }

  // 通用问卷（导入生成的 custom 模板）
  if (genericData) {
    return (
      <SurveyFillForm
        title={genericData.survey.title}
        description={genericData.survey.description}
        deadline={genericData.survey.deadline}
        numbering={genericData.survey.numbering}
        sections={genericData.sections}
        questions={genericData.questions}
        identityFields={genericData.collect_identity}
        draftKey={`survey_draft_generic_${inviteToken}`}
        onSubmit={async (answers: SurveyAnswers, identity) => {
          await submitNamedSurvey(inviteToken, answers, identity);
          localStorage.removeItem(`survey_draft_generic_${inviteToken}`);
          setSubmitted(true);
        }}
      />
    );
  }

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="max-w-2xl mx-auto px-4 py-6 space-y-4">
        {/* Header */}
        <div className="bg-white rounded-2xl shadow-sm p-5">
          <h1 className="text-lg font-bold text-gray-900">{surveyTitle}</h1>
          <p className="text-sm text-gray-500 mt-1">
            {participantName} · {answeredCount}/{totalGroups} 题
            {restored && answeredCount > 0 && (
              <span className="text-green-600 ml-2">(已恢复 {answeredCount} 题)</span>
            )}
          </p>
          <div className="h-2 bg-gray-100 rounded-full overflow-hidden mt-3">
            <div className="h-full bg-blue-500 rounded-full transition-all duration-300" style={{ width: `${progress * 100}%` }} />
          </div>
        </div>

        {/* Error message */}
        {error && (
          <div className="bg-red-50 border border-red-200 rounded-xl p-3 text-sm text-red-700">{error}</div>
        )}

        {/* Questions */}
        {questions.slice(currentGroup, currentGroup + GROUP_SIZE).map(q => {
          const resp = responses[q.index] || { most: -1, least: -1 };
          const isUnanswered = unansweredWarning.includes(q.index);
          return (
            <div key={q.index} className={`bg-white rounded-2xl shadow-sm p-5 border-2 transition-colors ${
              isUnanswered ? 'border-red-300' : 'border-transparent'
            }`}>
              <h3 className="text-sm font-semibold text-gray-800 mb-3">
                第 {q.index + 1} 题
                {isUnanswered && <span className="text-red-500 font-normal ml-2">请完成</span>}
              </h3>
              <div className="space-y-2">
                {q.items.map((item, i) => (
                  <div key={i} className="flex items-center gap-3 py-2 px-3 rounded-lg hover:bg-gray-50">
                    <span className="flex-1 text-sm text-gray-700">{item.text}</span>
                    <div className="flex gap-2 flex-shrink-0">
                      <button
                        onClick={() => handleSelect(q.index, 'most', i)}
                        className={`px-3 py-1 text-xs rounded-md border transition-colors ${
                          resp.most === i
                            ? 'bg-blue-100 border-blue-300 text-blue-700 font-medium'
                            : 'bg-white border-gray-200 text-gray-500 hover:border-blue-200'
                        }`}
                      >
                        最像我
                      </button>
                      <button
                        onClick={() => handleSelect(q.index, 'least', i)}
                        className={`px-3 py-1 text-xs rounded-md border transition-colors ${
                          resp.least === i
                            ? 'bg-red-100 border-red-300 text-red-700 font-medium'
                            : 'bg-white border-gray-200 text-gray-500 hover:border-red-200'
                        }`}
                      >
                        最不像我
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          );
        })}

        {/* Unanswered warning */}
        {unansweredWarning.length > 0 && (
          <div className="bg-red-50 border border-red-200 rounded-xl p-3 text-sm text-red-700">
            还有 {unansweredWarning.length} 题未完成
          </div>
        )}

        {/* Navigation */}
        <div className="flex items-center justify-between">
          <button
            onClick={goPrev}
            disabled={currentGroup === 0}
            className="px-4 py-2 text-sm border border-gray-200 rounded-lg disabled:opacity-30"
          >
            上一页
          </button>
          {currentGroup + GROUP_SIZE < totalGroups ? (
            <button
              onClick={goNext}
              className="px-4 py-2 text-sm bg-blue-600 text-white rounded-lg hover:bg-blue-700"
            >
              下一页
            </button>
          ) : (
            <button
              onClick={handleSubmit}
              disabled={submitting || answeredCount < totalGroups}
              className="px-6 py-2 text-sm bg-green-600 text-white rounded-lg hover:bg-green-700 disabled:opacity-50"
            >
              {submitting ? '提交中...' : `提交 (${answeredCount}/${totalGroups})`}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
