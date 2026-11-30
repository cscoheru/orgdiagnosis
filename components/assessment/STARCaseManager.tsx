'use client';

import { useState, useEffect } from 'react';
import { extractSTARCase, updateSTARCase, deleteSTARCase, scoreSTAR } from '@/lib/api/assessment-api';
import type { STARAssessment, STARCase } from '@/types/assessment';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000';

const STAR_CARDS = [
  { key: 'situation', letter: 'S', label: 'Situation 现状', desc: '关键问题或挑战', color: 'border-blue-500 bg-blue-50', text: 'text-blue-700' },
  { key: 'target', letter: 'T', label: 'Target 目标', desc: '想要达成的目标', color: 'border-amber-500 bg-amber-50', text: 'text-amber-700' },
  { key: 'action', letter: 'A', label: 'Action 行动', desc: '亲自采取的关键行动', color: 'border-green-500 bg-green-50', text: 'text-green-700' },
  { key: 'result', letter: 'R', label: 'Result 结果', desc: '行动直接产生的结果', color: 'border-purple-500 bg-purple-50', text: 'text-purple-700' },
] as const;

type StarField = typeof STAR_CARDS[number]['key'];

interface Props {
  assessmentKey: string;
  onScored: () => void;
}

export default function STARCaseManager({ assessmentKey, onScored }: Props) {
  const [cases, setCases] = useState<STARCase[]>([]);
  const [loading, setLoading] = useState(true);
  const [newText, setNewText] = useState('');
  const [newTitle, setNewTitle] = useState('');
  const [extracting, setExtracting] = useState(false);
  const [scoring, setScoring] = useState(false);
  const [editingCase, setEditingCase] = useState<string | null>(null);
  const [editElements, setEditElements] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const fetchAssessment = async () => {
      try {
        const res = await fetch(`${API_BASE}/api/v1/assessment/star/${assessmentKey}`);
        if (!res.ok) return;
        const data = await res.json();
        const found: STARAssessment | undefined = data.assessment;
        if (!cancelled && found) {
          setCases(found.properties.star_cases || []);
        }
      } catch { /* silent */ }
      if (!cancelled) setLoading(false);
    };
    fetchAssessment();
    return () => { cancelled = true; };
  }, [assessmentKey]);

  const handleExtract = async () => {
    if (!newText.trim()) return;
    setExtracting(true);
    setError(null);
    try {
      const result = await extractSTARCase(assessmentKey, newText, newTitle || undefined);
      const updatedCases = result.assessment?.properties?.star_cases || [];
      setCases(updatedCases);
      setNewText('');
      setNewTitle('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'AI提取失败，请缩短文本后重试');
    } finally {
      setExtracting(false);
    }
  };

  const handleEdit = (c: STARCase) => {
    setEditingCase(c.id);
    setEditElements({ ...c.star_elements });
  };

  const handleSaveEdit = async (caseId: string) => {
    try {
      await updateSTARCase(assessmentKey, caseId, { star_elements: editElements });
      setCases(prev => prev.map(c =>
        c.id === caseId ? { ...c, star_elements: { ...editElements } as any } : c
      ));
      setEditingCase(null);
    } catch { /* silent */ }
  };

  const handleDelete = async (caseId: string) => {
    try {
      const result = await deleteSTARCase(assessmentKey, caseId);
      setCases(result.assessment?.properties?.star_cases || []);
    } catch { /* silent */ }
  };

  const handleToggleReport = async (c: STARCase) => {
    try {
      await updateSTARCase(assessmentKey, c.id, { selected_for_report: !c.selected_for_report });
      setCases(prev => prev.map(x =>
        x.id === c.id ? { ...x, selected_for_report: !x.selected_for_report } : x
      ));
    } catch { /* silent */ }
  };

  const handleScore = async () => {
    setScoring(true);
    setError(null);
    try {
      await scoreSTAR(assessmentKey);
      onScored();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'AI评分失败');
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
      {/* Existing cases */}
      {cases.length > 0 && (
        <div className="space-y-3">
          <h3 className="text-sm font-semibold text-gray-800">已提取案例 ({cases.length})</h3>
          {cases.map((c) => (
            <div key={c.id} className="bg-white border border-gray-200 rounded-xl p-4">
              <div className="flex items-center justify-between mb-3">
                <div className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={c.selected_for_report}
                    onChange={() => handleToggleReport(c)}
                    className="accent-indigo-600"
                    title="纳入PPT报告"
                  />
                  <span className="text-sm font-medium text-gray-800">{c.title}</span>
                </div>
                <div className="flex gap-2">
                  <button onClick={() => handleEdit(c)}
                    className="px-2 py-1 text-xs text-gray-500 hover:text-indigo-600 border border-gray-200 rounded">
                    编辑
                  </button>
                  <button onClick={() => handleDelete(c.id)}
                    className="px-2 py-1 text-xs text-gray-500 hover:text-red-600 border border-gray-200 rounded">
                    删除
                  </button>
                </div>
              </div>

              {editingCase === c.id ? (
                /* Edit mode: 4 cards with textareas */
                <div className="space-y-3">
                  {STAR_CARDS.map(s => (
                    <div key={s.key} className={`border-l-4 ${s.color} rounded-r-lg p-3`}>
                      <div className="flex items-center gap-2 mb-1">
                        <span className={`text-sm font-bold ${s.text}`}>{s.letter}</span>
                        <span className="text-xs font-medium text-gray-600">{s.label}</span>
                        <span className="text-xs text-gray-400">— {s.desc}</span>
                      </div>
                      <textarea
                        value={editElements[s.key] || ''}
                        onChange={e => setEditElements(prev => ({ ...prev, [s.key]: e.target.value }))}
                        className="w-full h-24 px-2 py-1 text-sm border border-gray-200 rounded-md resize-y"
                      />
                    </div>
                  ))}
                  <div className="flex justify-end gap-2">
                    <button onClick={() => setEditingCase(null)}
                      className="px-3 py-1.5 text-xs text-gray-500 border border-gray-200 rounded-lg">取消</button>
                    <button onClick={() => handleSaveEdit(c.id)}
                      className="px-3 py-1.5 text-xs bg-indigo-600 text-white rounded-lg">保存</button>
                  </div>
                </div>
              ) : (
                /* View mode: 4 cards with content */
                <div className="grid grid-cols-1 gap-2">
                  {STAR_CARDS.map(s => (
                    <div key={s.key} className={`border-l-4 ${s.color} rounded-r-lg p-3`}>
                      <div className="flex items-center gap-2 mb-1">
                        <span className={`text-sm font-bold ${s.text}`}>{s.letter}</span>
                        <span className="text-xs font-medium text-gray-600">{s.label}</span>
                      </div>
                      <p className="text-sm text-gray-700 whitespace-pre-wrap">
                        {(c.star_elements as any)?.[s.key] || '（未提取）'}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* New case input */}
      <div className="bg-white border border-gray-200 rounded-xl p-4">
        <h3 className="text-sm font-semibold text-gray-800 mb-3">
          {cases.length > 0 ? '添加新案例' : '粘贴案例文本'}
        </h3>
        <p className="text-xs text-gray-500 mb-2">
          粘贴一个行为面谈片段（建议 2000 字以内），AI 将提取该片段的 STAR 要素
        </p>
        <input
          value={newTitle}
          onChange={e => setNewTitle(e.target.value)}
          className="w-full px-3 py-1.5 text-sm border border-gray-200 rounded-md mb-2"
          placeholder="案例标题（可选，如：主导XX项目）"
        />
        <textarea
          value={newText}
          onChange={e => setNewText(e.target.value)}
          placeholder="在此粘贴一个案例的面谈文本..."
          className="w-full h-48 px-3 py-2 text-sm border border-gray-200 rounded-lg resize-y"
        />
        <div className="flex items-center justify-between mt-3">
          <span className="text-xs text-gray-400">{newText.length} 字</span>
          <button
            onClick={handleExtract}
            disabled={extracting || !newText.trim()}
            className="px-5 py-2 text-sm bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 disabled:opacity-50"
          >
            {extracting ? 'AI提取中...' : 'AI提取STAR'}
          </button>
        </div>
        {error && <p className="text-sm text-red-600 mt-2">{error}</p>}
      </div>

      {/* Score button */}
      {cases.length > 0 && (
        <div className="flex justify-end">
          <button
            onClick={handleScore}
            disabled={scoring}
            className="px-6 py-2 text-sm bg-green-600 text-white rounded-lg hover:bg-green-700 disabled:opacity-50"
          >
            {scoring ? 'AI评分中...' : `确认并AI评分 (${cases.length}个案例)`}
          </button>
        </div>
      )}
    </div>
  );
}
