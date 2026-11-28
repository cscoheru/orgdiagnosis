'use client';

import { useState, useEffect } from 'react';
import STARInput from './STARInput';
import STARCaseManager from './STARCaseManager';
import STARScoreCard from './STARScoreCard';
import { listSTARAssessments } from '@/lib/api/assessment-api';
import type { STARAssessment } from '@/types/assessment';

type Step = 'input' | 'cases' | 'result';
type Tab = 'evaluate' | 'history';

interface Props {
  projectId: string;
}

export default function ThreeFAssessment({ projectId }: Props) {
  const [tab, setTab] = useState<Tab>('evaluate');
  const [step, setStep] = useState<Step>('input');
  const [assessmentKey, setAssessmentKey] = useState<string | null>(null);
  const [history, setHistory] = useState<STARAssessment[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);

  useEffect(() => {
    if (tab === 'history') {
      setLoadingHistory(true);
      listSTARAssessments(projectId)
        .then(data => setHistory(data.items || []))
        .catch(() => setHistory([]))
        .finally(() => setLoadingHistory(false));
    }
  }, [tab, projectId]);

  const handleCreated = (key: string) => {
    setAssessmentKey(key);
    setStep('cases');
  };

  const handleScored = () => {
    setStep('result');
  };

  const handleReset = () => {
    setAssessmentKey(null);
    setStep('input');
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold text-gray-900">3F 人才评估</h2>
          <p className="text-sm text-gray-500">STAR行为面谈 · 四四五人才模型 · AI辅助评分</p>
        </div>
      </div>

      {/* Sub-tabs */}
      <div className="flex gap-1 bg-gray-100 rounded-xl p-1 w-fit">
        {([
          { id: 'evaluate' as Tab, label: '评估' },
          { id: 'history' as Tab, label: '评估记录' },
        ]).map(t => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            className={`px-4 py-2 rounded-lg text-sm font-medium transition-all ${
              tab === t.id
                ? 'bg-white text-indigo-700 shadow-sm'
                : 'text-gray-500 hover:text-gray-700'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'evaluate' && (
        <>
          {/* Step indicator */}
          <div className="flex items-center gap-2 text-sm">
            {([
              { id: 'input', label: '1. 基本信息', active: step === 'input' },
              { id: 'cases', label: '2. 案例提取', active: step === 'cases' },
              { id: 'result', label: '3. 评估结果', active: step === 'result' },
            ]).map((s, i) => (
              <div key={s.id} className="flex items-center gap-2">
                {i > 0 && <span className="text-gray-300">→</span>}
                <span className={`px-3 py-1 rounded-full text-xs font-medium ${
                  s.active
                    ? 'bg-indigo-100 text-indigo-700'
                    : 'bg-gray-100 text-gray-400'
                }`}>
                  {s.label}
                </span>
              </div>
            ))}
          </div>

          {step === 'input' && (
            <STARInput projectId={projectId} onCreated={handleCreated} />
          )}
          {step === 'cases' && assessmentKey && (
            <STARCaseManager assessmentKey={assessmentKey} onScored={handleScored} />
          )}
          {step === 'result' && assessmentKey && (
            <STARScoreCard assessmentKey={assessmentKey} onReset={handleReset} />
          )}
        </>
      )}

      {tab === 'history' && (
        <>
          {loadingHistory ? (
            <div className="flex items-center justify-center h-32">
              <div className="w-5 h-5 border-2 border-blue-600 border-t-transparent rounded-full animate-spin" />
            </div>
          ) : history.length === 0 ? (
            <div className="bg-white border border-gray-200 rounded-xl p-8 text-center">
              <p className="text-gray-500 text-sm">暂无评估记录</p>
            </div>
          ) : (
            <div className="space-y-2">
              {history.map(a => {
                const p = a.properties;
                const isSelected = selectedKey === a._key;
                const caseCount = p.star_cases?.length || 0;
                return (
                  <div
                    key={a._key}
                    onClick={() => setSelectedKey(isSelected ? null : a._key)}
                    className={`bg-white border rounded-xl p-4 cursor-pointer transition-colors ${
                      isSelected ? 'border-indigo-300 ring-1 ring-indigo-200' : 'border-gray-200 hover:border-gray-300'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <div>
                        <span className="font-medium text-gray-800">{p.employee_name || '未知'}</span>
                        <span className="text-xs text-gray-500 ml-2">{p.department} {p.position}</span>
                        {caseCount > 0 && (
                          <span className="text-xs text-gray-400 ml-2">{caseCount}个案例</span>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        <span className={`px-2 py-0.5 rounded-full text-xs ${
                          p.status === 'scored'
                            ? 'bg-green-100 text-green-700'
                            : p.status === 'review'
                              ? 'bg-amber-100 text-amber-700'
                              : 'bg-gray-100 text-gray-600'
                        }`}>
                          {p.status === 'scored' ? '已评分' : p.status === 'review' ? '待评分' : '提取中'}
                        </span>
                        {p.talent_type && (
                          <span className="px-2 py-0.5 rounded-full text-xs bg-indigo-100 text-indigo-700">
                            {p.talent_type}
                          </span>
                        )}
                      </div>
                    </div>
                    {isSelected && (
                      <div className="mt-3 pt-3 border-t border-gray-100">
                        <STARScoreCard assessmentKey={a._key} onReset={() => setSelectedKey(null)} />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}
    </div>
  );
}
