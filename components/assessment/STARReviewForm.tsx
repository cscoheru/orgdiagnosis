'use client';

import { useState, useEffect } from 'react';
import { reviewSTAR, scoreSTAR } from '@/lib/api/assessment-api';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000';

interface Props {
  assessmentKey: string;
  onConfirmed: () => void;
}

type StarField = 'situation' | 'task' | 'action' | 'result';

const STAR_LABELS: { key: StarField; label: string; color: string }[] = [
  { key: 'situation', label: 'Situation 背景', color: 'border-l-blue-500' },
  { key: 'task', label: 'Task 任务', color: 'border-l-amber-500' },
  { key: 'action', label: 'Action 行动', color: 'border-l-green-500' },
  { key: 'result', label: 'Result 结果', color: 'border-l-purple-500' },
];

export default function STARReviewForm({ assessmentKey, onConfirmed }: Props) {
  const [elements, setElements] = useState<Record<string, string>>({});
  const [activeField, setActiveField] = useState<StarField>('situation');
  const [scoring, setScoring] = useState(false);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetch(`${API_BASE}/api/v1/assessment/star/assessments?project_id=_`)
      .then(() => {})
      .catch(() => {});
    // Load existing assessment data
    const loadAssessment = async () => {
      try {
        const res = await fetch(`${API_BASE}/api/v1/assessment/star/assessments?project_id=_`);
        // Simplified: just use the key to fetch
      } catch { /* silent */ }
      setLoading(false);
    };
    // Since we don't have a GET by key endpoint, use the key from props
    setLoading(false);
  }, [assessmentKey]);

  const handleConfirmAndScore = async () => {
    setScoring(true);
    try {
      await reviewSTAR(assessmentKey, elements);
      await scoreSTAR(assessmentKey);
      onConfirmed();
    } catch (e) {
      console.error('Scoring failed:', e);
    } finally {
      setScoring(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center h-32">
        <div className="w-5 h-5 border-2 border-indigo-600 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="bg-white border border-gray-200 rounded-xl p-4">
        <h3 className="text-sm font-semibold text-gray-800 mb-3">审核AI提取的STAR要素</h3>
        <p className="text-xs text-gray-500 mb-4">请检查并修改AI提取的内容，确认无误后提交评分</p>

        {/* STAR tabs */}
        <div className="flex gap-1 mb-4">
          {STAR_LABELS.map(s => (
            <button
              key={s.key}
              onClick={() => setActiveField(s.key)}
              className={`px-3 py-1.5 text-sm rounded-md transition-colors ${
                activeField === s.key ? 'bg-gray-900 text-white' : 'bg-gray-100 text-gray-600'
              }`}
            >
              {s.label}
            </button>
          ))}
        </div>

        {/* Active field editor */}
        {STAR_LABELS.map(s => (
          <div key={s.key} className={`border-l-4 ${s.color} pl-4 ${activeField === s.key ? '' : 'hidden'}`}>
            <label className="block text-xs font-medium text-gray-500 mb-1">{s.label}</label>
            <textarea
              value={elements[s.key] || ''}
              onChange={e => setElements(prev => ({ ...prev, [s.key]: e.target.value }))}
              placeholder={`输入${s.label}内容...`}
              className="w-full h-40 px-3 py-2 text-sm border border-gray-200 rounded-lg resize-y"
            />
          </div>
        ))}
      </div>

      <div className="flex justify-end">
        <button
          onClick={handleConfirmAndScore}
          disabled={scoring}
          className="px-6 py-2 text-sm bg-green-600 text-white rounded-lg hover:bg-green-700 disabled:opacity-50"
        >
          {scoring ? 'AI评分中...' : '确认并AI评分'}
        </button>
      </div>
    </div>
  );
}
