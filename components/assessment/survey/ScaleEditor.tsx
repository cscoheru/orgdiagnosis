'use client';

import { useMemo, useState } from 'react';
import { regenerateScale, updateScale } from '@/lib/api/survey-tools-api';
import type { ScoringModel, SurveyQuestion } from '@/types/survey';

interface Props {
  surveyKey: string;
  questions: SurveyQuestion[];
  scoringModel: ScoringModel;
  onSaved: (model: ScoringModel) => void;
}

export default function ScaleEditor({ surveyKey, questions, scoringModel, onSaved }: Props) {
  const [model, setModel] = useState<ScoringModel>(scoringModel);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  // 反向计分按选项值勾选，先把每题的可选值摊平成 题号 → [{value,label}]
  const optionMap = useMemo(() => {
    const map = new Map<string, Array<{ value: string; label: string }>>();
    for (const q of questions) {
      const values = [...(q.options || []), ...(q.columns || [])];
      if (values.length > 0) map.set(q.id, values);
    }
    return map;
  }, [questions]);

  const patchDimension = (index: number, patch: Partial<ScoringModel['dimensions'][number]>) => {
    setModel((prev) => ({
      ...prev,
      dimensions: prev.dimensions.map((d, i) => (i === index ? { ...d, ...patch } : d)),
    }));
  };

  const toggleReverse = (index: number, value: string) => {
    setModel((prev) => ({
      ...prev,
      dimensions: prev.dimensions.map((d, i) => {
        if (i !== index) return d;
        const current = new Set(d.reverse || []);
        if (current.has(value)) current.delete(value);
        else current.add(value);
        return { ...d, reverse: Array.from(current) };
      }),
    }));
  };

  const handleSave = async () => {
    setSaving(true);
    setMessage(null);
    try {
      await updateScale(surveyKey, model);
      setMessage({ kind: 'ok', text: '量表已保存' });
      onSaved(model);
    } catch (e) {
      setMessage({ kind: 'error', text: e instanceof Error ? e.message : '保存失败' });
    } finally {
      setSaving(false);
    }
  };

  const handleRegenerate = async () => {
    if (!confirm('按当前题目重新生成量表会覆盖现有维度、指标与分组口径，确定继续？')) return;
    setSaving(true);
    setMessage(null);
    try {
      const result = await regenerateScale(surveyKey);
      setModel(result.scoring_model);
      setMessage({ kind: 'ok', text: '已按当前题目重新生成量表初稿' });
      onSaved(result.scoring_model);
    } catch (e) {
      setMessage({ kind: 'error', text: e instanceof Error ? e.message : '生成失败' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-gray-500">
          维度按章节和选项结构自动分组；均值维度可勾选反向题，分布维度只统计选项占比。
        </p>
        <div className="flex gap-2">
          <button
            onClick={handleRegenerate}
            disabled={saving}
            className="px-3 py-2 text-xs border border-gray-200 rounded-lg hover:border-gray-400 disabled:opacity-50"
          >
            按题目重新生成
          </button>
          <button
            onClick={handleSave}
            disabled={saving}
            className="px-4 py-2 text-sm bg-[#1C1C1C] text-white rounded-lg hover:bg-black disabled:opacity-50"
          >
            {saving ? '处理中…' : '保存量表'}
          </button>
        </div>
      </div>

      {message && (
        <div className={`text-xs rounded-lg px-3 py-2 ${
          message.kind === 'ok' ? 'bg-green-50 text-green-700' : 'bg-red-50 text-red-700'
        }`}>
          {message.text}
        </div>
      )}

      <div className="bg-white border border-gray-200 rounded-xl p-4 space-y-4">
        <h4 className="text-sm font-semibold text-gray-900">维度（{model.dimensions.length}）</h4>
        {model.dimensions.length === 0 && (
          <p className="text-xs text-amber-700">还没有维度，可用「按题目重新生成」得到初稿，或检查题目结构。</p>
        )}
        {model.dimensions.map((dim, index) => (
          <div key={dim.key} className="border border-gray-100 rounded-lg p-3 space-y-2">
            <div className="flex flex-wrap items-center gap-3">
              <input
                value={dim.name}
                onChange={(e) => patchDimension(index, { name: e.target.value })}
                className="text-sm font-medium border border-gray-200 rounded px-2 py-1 flex-1 min-w-[10rem]"
              />
              <select
                value={dim.method}
                onChange={(e) =>
                  patchDimension(index, { method: e.target.value as 'mean' | 'distribution' })
                }
                className="text-xs border border-gray-200 rounded px-2 py-1"
              >
                <option value="mean">均值</option>
                <option value="distribution">分布</option>
              </select>
              {dim.method === 'mean' && (
                <label className="flex items-center gap-1.5 text-xs text-gray-600">
                  满分
                  <input
                    type="number"
                    min={2}
                    value={dim.scale_max ?? ''}
                    onChange={(e) => patchDimension(index, { scale_max: Number(e.target.value) || null })}
                    className="w-16 border border-gray-200 rounded px-2 py-1 text-xs"
                  />
                </label>
              )}
            </div>

            <p className="text-xs text-gray-400">
              题目：{dim.questions.join('、') || '—'}
              {dim.unknown_options?.length ? `；不计入均值的选项：${dim.unknown_options.join('、')}` : ''}
            </p>

            {dim.method === 'mean' && (
              <div>
                <p className="text-xs text-gray-400 mb-1">反向计分（选中表示该选项按 满分+1−原值 折算）</p>
                <div className="flex flex-wrap gap-2">
                  {dim.questions.flatMap((qid) =>
                    (optionMap.get(qid) || []).map((option) => {
                      const checked = (dim.reverse || []).includes(option.value);
                      return (
                        <label
                          key={`${qid}-${option.value}`}
                          className={`flex items-center gap-1 text-[11px] px-2 py-1 rounded border cursor-pointer ${
                            checked
                              ? 'border-[#1C1C1C] bg-gray-50 text-gray-800'
                              : 'border-gray-200 text-gray-500'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleReverse(index, option.value)}
                            className="accent-[#1C1C1C]"
                          />
                          <span className="font-mono text-gray-300">{qid}</span>
                          {option.label}
                        </label>
                      );
                    }),
                  )}
                  {dim.questions.every((qid) => !optionMap.get(qid)?.length) && (
                    <span className="text-xs text-gray-400">该维度题目没有可勾选的选项（矩阵维度请人工确认口径）</span>
                  )}
                </div>
              </div>
            )}
          </div>
        ))}
      </div>

      {model.indicators.length > 0 && (
        <div className="bg-white border border-gray-200 rounded-xl p-4">
          <h4 className="text-sm font-semibold text-gray-900 mb-2">指标（{model.indicators.length}）</h4>
          <div className="space-y-2">
            {model.indicators.map((ind, index) => (
              <div key={ind.key} className="flex flex-wrap items-center gap-3 text-xs">
                <input
                  value={ind.name}
                  onChange={(e) =>
                    setModel((prev) => ({
                      ...prev,
                      indicators: prev.indicators.map((item, i) =>
                        i === index ? { ...item, name: e.target.value } : item,
                      ),
                    }))
                  }
                  className="border border-gray-200 rounded px-2 py-1 flex-1 min-w-[10rem]"
                />
                <span className="text-gray-400">
                  {ind.type === 'prevalence' ? '普及率' : ind.type === 'unknown_ratio' ? '不清楚占比' : '排序均值'}
                  {' · '}
                  {ind.question}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="bg-white border border-gray-200 rounded-xl p-4 grid sm:grid-cols-2 gap-4">
        <div>
          <h4 className="text-sm font-semibold text-gray-900 mb-2">分层口径</h4>
          {model.segments.length === 0 && <p className="text-xs text-gray-400">未配置分层</p>}
          {model.segments.map((seg) => (
            <div key={seg.by} className="text-xs text-gray-600 mb-1.5">
              <span className="font-mono text-gray-400 mr-1">{seg.by}</span>
              {Object.keys(seg.groups).join(' / ') || '按原始取值'}
            </div>
          ))}
        </div>
        <div>
          <h4 className="text-sm font-semibold text-gray-900 mb-2">有效性</h4>
          <label className="flex items-center gap-2 text-xs text-gray-600">
            最低完成率
            <input
              type="number"
              min={0}
              max={1}
              step={0.05}
              value={model.validity?.min_completion ?? 1}
              onChange={(e) =>
                setModel((prev) => ({
                  ...prev,
                  validity: { ...prev.validity, min_completion: Number(e.target.value) },
                }))
              }
              className="w-20 border border-gray-200 rounded px-2 py-1 text-xs"
            />
          </label>
          <p className="text-xs text-gray-400 mt-1">
            必答题 {model.validity?.required_questions?.length || 0} 道
          </p>
        </div>
      </div>

      {model.open_items.length > 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-4">
          <p className="text-xs font-medium text-amber-800 mb-1">未纳入量表的题项</p>
          <ul className="space-y-0.5">
            {model.open_items.map((item) => (
              <li key={item.question} className="text-xs text-amber-700">
                <span className="font-mono">{item.question}</span> · {item.reason}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
