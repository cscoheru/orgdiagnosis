'use client';

import { useEffect, useMemo, useState } from 'react';
import { getSurveyAnalysis } from '@/lib/api/survey-tools-api';
import type { ScoringModel, SurveyAnalysis, SurveyQuestion } from '@/types/survey';

interface Props {
  surveyKey: string;
  scoringModel?: ScoringModel;
  questions?: SurveyQuestion[];
}

export default function SurveyStatsTab({ surveyKey, scoringModel, questions = [] }: Props) {
  const [analysis, setAnalysis] = useState<SurveyAnalysis | null>(null);
  const [segmentBy, setSegmentBy] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    getSurveyAnalysis(surveyKey, segmentBy || undefined)
      .then((data) => {
        if (cancelled) return;
        setAnalysis(data);
        setError(null);
      })
      .catch((e) => { if (!cancelled) setError(e instanceof Error ? e.message : '加载统计失败'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [surveyKey, segmentBy]);

  const scaleMax = useMemo(() => {
    const map = new Map<string, number | null>();
    for (const dim of scoringModel?.dimensions || []) map.set(dim.key, dim.scale_max);
    return map;
  }, [scoringModel]);

  const optionLabels = useMemo(() => {
    const map = new Map<string, Map<string, string>>();
    for (const q of questions) {
      const labels = new Map<string, string>();
      for (const option of [...(q.options || []), ...(q.columns || [])]) {
        labels.set(option.value, option.label);
      }
      map.set(q.id, labels);
    }
    return map;
  }, [questions]);

  if (loading) {
    return (
      <div className="flex items-center justify-center h-32">
        <div className="w-5 h-5 border-2 border-gray-800 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="bg-white border border-gray-200 rounded-xl p-6 text-center">
        <p className="text-xs text-[#B23A2E]">{error}</p>
      </div>
    );
  }

  if (!analysis || analysis.n === 0) {
    return (
      <div className="bg-white border border-gray-200 rounded-xl p-8 text-center">
        <p className="text-sm text-gray-400">还没有有效作答</p>
        <p className="text-xs text-gray-400 mt-1">完成提交后这里会出现维度得分与选项分布。</p>
      </div>
    );
  }

  const segments = scoringModel?.segments || [];
  const buckets = Object.entries(analysis.by_segment || {});
  const prevalence = Object.entries(analysis.indicators || {}).filter(
    ([, value]) => (value as { type?: string }).type === 'prevalence',
  );
  const unknownRatios = Object.entries(analysis.indicators || {}).filter(
    ([, value]) => (value as { type?: string }).type === 'unknown_ratio',
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 bg-white border border-gray-200 rounded-xl p-4">
        <div className="flex items-center gap-5 text-xs text-gray-600">
          <span>
            有效作答 <span className="text-base font-semibold text-gray-900">{analysis.n}</span> 份
          </span>
          <span className="text-gray-400">总提交 {analysis.total_responses ?? analysis.n}</span>
          {analysis.skipped_other_version > 0 && (
            <span className="text-amber-700">
              {analysis.skipped_other_version} 份题目版本不一致，未纳入
            </span>
          )}
        </div>
        {segments.length > 0 && (
          <label className="flex items-center gap-2 text-xs text-gray-600">
            分层
            <select
              value={segmentBy}
              onChange={(e) => { setLoading(true); setError(null); setSegmentBy(e.target.value); }}
              className="border border-gray-200 rounded-lg px-2 py-1.5 text-xs"
            >
              <option value="">全部分层</option>
              {segments.map((seg) => (
                <option key={seg.by} value={seg.by}>
                  {seg.label || seg.by}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      <div className="bg-white border border-gray-200 rounded-xl p-4">
        <h4 className="text-sm font-semibold text-gray-900 mb-3">维度得分</h4>
        <div className="space-y-3">
          {Object.entries(analysis.dimensions).map(([key, stat]) => {
            const max = scaleMax.get(key) || null;
            const width = stat.mean !== null && max ? Math.min(100, Math.max(0, (stat.mean / max) * 100)) : null;
            return (
              <div key={key}>
                <div className="flex items-center justify-between text-xs">
                  <span className="text-gray-700">{stat.name}</span>
                  <span className="text-gray-500">
                    {stat.mean === null ? '—' : stat.mean.toFixed(2)}
                    {max ? ` / ${max}` : ''}
                    <span className="text-gray-300 ml-2">n={stat.n}</span>
                  </span>
                </div>
                <div className="h-2 bg-gray-100 rounded-full overflow-hidden mt-1">
                  <div
                    className="h-full bg-[#1C1C1C] rounded-full"
                    style={{ width: `${width ?? 0}%` }}
                  />
                </div>
              </div>
            );
          })}
          {Object.keys(analysis.dimensions).length === 0 && (
            <p className="text-xs text-gray-400">当前量表没有均值维度</p>
          )}
        </div>
      </div>

      {buckets.length > 0 && (
        <div className="bg-white border border-gray-200 rounded-xl p-4 overflow-x-auto">
          <h4 className="text-sm font-semibold text-gray-900 mb-3">分层对比</h4>
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-gray-100">
                <th className="text-left py-2 pr-4 text-gray-500 font-medium">维度</th>
                {buckets.map(([bucket]) => {
                  const [segKey, label] = bucket.split('::');
                  return (
                    <th key={bucket} className="text-right py-2 px-3 text-gray-500 font-medium whitespace-nowrap">
                      <span className="block text-[10px] text-gray-400 font-normal">{segKey}</span>
                      {label || '—'}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {Object.entries(analysis.dimensions).map(([key, dim]) => (
                <tr key={key} className="border-b border-gray-50">
                  <td className="py-2 pr-4 text-gray-700">{dim.name}</td>
                  {buckets.map(([bucket, dims]) => {
                    const cell = (dims as Record<string, { mean: number | null; n: number }>)[key];
                    return (
                      <td key={bucket} className="py-2 px-3 text-right text-gray-700">
                        {cell?.mean === null || cell?.mean === undefined ? '—' : cell.mean.toFixed(2)}
                        {cell ? <span className="text-gray-300 ml-1">({cell.n})</span> : null}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {Object.keys(analysis.distributions || {}).length > 0 && (
        <div className="bg-white border border-gray-200 rounded-xl p-4 space-y-4">
          <h4 className="text-sm font-semibold text-gray-900">选项分布</h4>
          {Object.entries(analysis.distributions).map(([qid, dist]) => {
            const labels = optionLabels.get(qid);
            const question = questions.find((q) => q.id === qid);
            return (
              <div key={qid}>
                <p className="text-xs text-gray-700 mb-2">
                  <span className="font-mono text-gray-400 mr-1">{qid}</span>
                  {question?.title || ''}
                </p>
                <div className="space-y-1.5">
                  {Object.entries(dist.rates).map(([value, rate]) => (
                    <div key={value} className="flex items-center gap-2 text-xs">
                      <span className="w-40 text-gray-600 truncate">{labels?.get(value) || value}</span>
                      <div className="flex-1 h-2 bg-gray-100 rounded-full overflow-hidden">
                        <div className="h-full bg-[#B23A2E]" style={{ width: `${rate * 100}%` }} />
                      </div>
                      <span className="w-14 text-right text-gray-500">
                        {(rate * 100).toFixed(1)}%
                        <span className="text-gray-300 ml-1">{dist.counts[value]}</span>
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {(prevalence.length > 0 || unknownRatios.length > 0) && (
        <div className="bg-white border border-gray-200 rounded-xl p-4 space-y-4">
          <h4 className="text-sm font-semibold text-gray-900">关键指标</h4>
          {prevalence.map(([key, value]) => {
            const data = value as { name?: string; n: number; rates: Record<string, number> };
            return (
              <div key={key}>
                <p className="text-xs text-gray-700 mb-1">
                  {data.name || key} <span className="text-gray-400">n={data.n}</span>
                </p>
                <div className="flex flex-wrap gap-3">
                  {Object.entries(data.rates).map(([option, rate]) => (
                    <span key={option} className="text-xs bg-gray-50 rounded px-2 py-1 text-gray-600">
                      {option} <span className="font-medium text-gray-900">{(rate * 100).toFixed(0)}%</span>
                    </span>
                  ))}
                </div>
              </div>
            );
          })}
          {unknownRatios.map(([key, value]) => {
            const data = value as { name?: string; n: number; mean: number | null };
            return (
              <div key={key} className="text-xs text-gray-600">
                {data.name || key}：不清楚/不确定占比{' '}
                <span className="font-medium text-gray-900">
                  {data.mean === null ? '—' : `${(data.mean * 100).toFixed(1)}%`}
                </span>
                <span className="text-gray-400">（n={data.n}）</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
