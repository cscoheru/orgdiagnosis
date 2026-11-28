'use client';

import { useState, useEffect, useCallback } from 'react';
import { analyzeOPI } from '@/lib/api/assessment-api';
import type { OPIQuestion } from '@/types/assessment';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000';
const STORAGE_KEY = (pid: string) => `opi_draft_${pid}`;

interface Props {
  projectId: string;
  onComplete: (result: any) => void;
}

export default function OPIQuestionnaire({ projectId, onComplete }: Props) {
  const [questions, setQuestions] = useState<OPIQuestion[]>([]);
  const [loading, setLoading] = useState(true);
  const [currentGroup, setCurrentGroup] = useState(0);
  const [responses, setResponses] = useState<Record<string, { most: number; least: number }>>({});
  const [submitting, setSubmitting] = useState(false);
  const [employeeName, setEmployeeName] = useState('');
  const [unansweredWarning, setUnansweredWarning] = useState<number[]>([]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [restored, setRestored] = useState(false);

  // Restore draft from localStorage on mount
  useEffect(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY(projectId));
      if (raw) {
        const draft = JSON.parse(raw);
        if (draft.responses && Object.keys(draft.responses).length > 0) {
          setResponses(draft.responses);
          if (draft.employeeName) setEmployeeName(draft.employeeName);
          if (typeof draft.currentGroup === 'number') setCurrentGroup(draft.currentGroup);
        }
      }
    } catch { /* ignore */ }
    setRestored(true);
  }, [projectId]);

  // Persist draft
  const saveDraft = useCallback(() => {
    if (!restored) return;
    try {
      localStorage.setItem(STORAGE_KEY(projectId), JSON.stringify({
        responses,
        employeeName,
        currentGroup,
        savedAt: Date.now(),
      }));
    } catch { /* ignore */ }
  }, [projectId, responses, employeeName, currentGroup, restored]);

  useEffect(() => { saveDraft(); }, [saveDraft]);

  useEffect(() => {
    fetch(`${API_BASE}/api/v1/assessment/opi/questions`)
      .then(r => r.json())
      .then(data => {
        setQuestions(data.questions || []);
        setLoading(false);
      })
      .catch(e => {
        setErrorMsg('加载问卷失败: ' + (e instanceof Error ? e.message : String(e)));
        setLoading(false);
      });
  }, []);

  const totalGroups = questions.length;
  const answeredCount = Object.keys(responses).length;
  const progress = totalGroups > 0 ? answeredCount / totalGroups : 0;

  const handleSelect = (qIndex: number, type: 'most' | 'least', itemIndex: number) => {
    setResponses(prev => {
      const current = prev[qIndex] || { most: -1, least: -1 };
      const updated = { ...current, [type]: itemIndex };
      if (updated.most === updated.least && updated.most !== -1) {
        return prev;
      }
      return { ...prev, [qIndex]: updated };
    });
    if (unansweredWarning.includes(qIndex)) {
      setUnansweredWarning(prev => prev.filter(i => i !== qIndex));
    }
  };

  const checkCurrentPage = (): number[] => {
    const visible = questions.slice(currentGroup, currentGroup + 5);
    return visible
      .filter(q => {
        const r = responses[q.index];
        return !r || r.most === -1 || r.least === -1;
      })
      .map(q => q.index);
  };

  const goNext = () => {
    const missing = checkCurrentPage();
    if (missing.length > 0) {
      setUnansweredWarning(missing);
      return;
    }
    setUnansweredWarning([]);
    setCurrentGroup(currentGroup + 5);
  };

  const goPrev = () => {
    setUnansweredWarning([]);
    setCurrentGroup(Math.max(0, currentGroup - 5));
  };

  const handleSubmit = async () => {
    if (!employeeName.trim() || answeredCount < totalGroups) return;
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const result = await analyzeOPI(projectId, employeeName, responses);
      if (result?.analysis) {
        onComplete(result.analysis);
        localStorage.removeItem(STORAGE_KEY(projectId));
      } else {
        setErrorMsg('提交返回数据异常，请重试');
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setErrorMsg('提交失败: ' + msg);
    } finally {
      setSubmitting(false);
    }
  };

  const clearDraft = () => {
    if (confirm('确定要清除已保存的作答吗？')) {
      localStorage.removeItem(STORAGE_KEY(projectId));
      setResponses({});
      setEmployeeName('');
      setCurrentGroup(0);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center h-32">
        <div className="w-5 h-5 border-2 border-blue-600 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Name input */}
      <div className="bg-white border border-gray-200 rounded-xl p-4">
        <label className="block text-sm font-medium text-gray-700 mb-1">被测评人姓名</label>
        <div className="flex items-center gap-3">
          <input
            value={employeeName}
            onChange={e => setEmployeeName(e.target.value)}
            placeholder="请输入姓名"
            className="w-full max-w-xs px-3 py-2 text-sm border border-gray-200 rounded-lg"
          />
          {restored && answeredCount > 0 && (
            <button onClick={clearDraft} className="text-xs text-gray-400 hover:text-red-500 whitespace-nowrap">
              清除作答
            </button>
          )}
        </div>
      </div>

      {/* Progress */}
      <div className="bg-white border border-gray-200 rounded-xl p-4">
        <div className="flex items-center justify-between mb-2">
          <span className="text-sm text-gray-500">
            答题进度
            {restored && answeredCount > 0 && (
              <span className="text-green-600 ml-1">(已自动恢复 {answeredCount} 题)</span>
            )}
          </span>
          <span className="text-sm font-medium text-gray-700">{answeredCount}/{totalGroups}</span>
        </div>
        <div className="h-2 bg-gray-100 rounded-full overflow-hidden">
          <div
            className="h-full bg-blue-500 rounded-full transition-all duration-300"
            style={{ width: `${progress * 100}%` }}
          />
        </div>
      </div>

      {/* Error message */}
      {errorMsg && (
        <div className="bg-red-50 border border-red-200 rounded-xl p-4 text-sm text-red-700">
          {errorMsg}
        </div>
      )}

      {/* Questions */}
      {questions.slice(currentGroup, currentGroup + 5).map(q => {
        const resp = responses[q.index] || { most: -1, least: -1 };
        const isUnanswered = unansweredWarning.includes(q.index);
        return (
          <div key={q.index} className={`bg-white rounded-xl p-5 border-2 transition-colors ${
            isUnanswered ? 'border-red-300 bg-red-50/30' : 'border-gray-200'
          }`}>
            <h3 className="text-sm font-semibold text-gray-800 mb-3">
              第 {q.index + 1} 题
              {isUnanswered && <span className="text-red-500 font-normal ml-2">请完成此题</span>}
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

      {/* Navigation */}
      {unansweredWarning.length > 0 && (
        <div className="bg-red-50 border border-red-200 rounded-xl p-3 text-sm text-red-700">
          还有 {unansweredWarning.length} 题未完成，请补充后再继续
        </div>
      )}
      <div className="flex items-center justify-between">
        <button
          onClick={goPrev}
          disabled={currentGroup === 0}
          className="px-4 py-2 text-sm border border-gray-200 rounded-lg disabled:opacity-30"
        >
          上一页
        </button>
        {currentGroup + 5 < totalGroups ? (
          <button
            onClick={goNext}
            className="px-4 py-2 text-sm bg-blue-600 text-white rounded-lg hover:bg-blue-700"
          >
            下一页
          </button>
        ) : (
          <button
            onClick={handleSubmit}
            disabled={submitting || !employeeName.trim() || answeredCount < totalGroups}
            className="px-6 py-2 text-sm bg-green-600 text-white rounded-lg hover:bg-green-700 disabled:opacity-50"
          >
            {submitting ? '提交中...' : `提交问卷 (${answeredCount}/${totalGroups})`}
          </button>
        )}
      </div>
    </div>
  );
}
