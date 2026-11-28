'use client';

import { useEffect, useMemo, useState } from 'react';
import { listSurveys } from '@/lib/api/assessment-api';
import { getSurveyAnalysis } from '@/lib/api/survey-tools-api';
import type { Survey } from '@/types/assessment';
import type { SurveyAnalysis } from '@/types/survey';

interface Props {
  projectId: string;
}

/**
 * 报告中心里的问卷汇总报告。
 * 先做成可打印的单页汇总（维度得分 + 分层对比 + 选项分布 + 关键指标），
 * 后续要接 Word/PDF 导出时，数据源仍是同一份 /analysis 结果。
 */
export default function SurveyReportView({ projectId }: Props) {
  const [surveys, setSurveys] = useState<Survey[]>([]);
  const [selectedKey, setSelectedKey] = useState('');
  const [analysis, setAnalysis] = useState<SurveyAnalysis | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    listSurveys(projectId)
      .then((data) => {
        const customs = (data.items || []).filter(
          (s) => s.properties.template === 'custom' && Boolean(s.properties.scoring_model),
        );
        setSurveys(customs);
        if (customs.length > 0) {
          setLoading(true);
          setSelectedKey(customs[0]._key);
        }
      })
      .catch(() => setSurveys([]));
  }, [projectId]);

  useEffect(() => {
    if (!selectedKey) return;
    let cancelled = false;
    getSurveyAnalysis(selectedKey)
      .then((data) => {
        if (cancelled) return;
        setAnalysis(data);
        setError(null);
      })
      .catch((e) => { if (!cancelled) setError(e instanceof Error ? e.message : '加载失败'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [selectedKey]);

  const survey = useMemo(
    () => surveys.find((s) => s._key === selectedKey) || null,
    [surveys, selectedKey],
  );

  const optionLabels = useMemo(() => {
    const map = new Map<string, Map<string, string>>();
    for (const q of survey?.properties.questions || []) {
      const labels = new Map<string, string>();
      for (const option of [...(q.options || []), ...(q.columns || [])]) {
        labels.set(option.value, option.label);
      }
      map.set(q.id, labels);
    }
    return map;
  }, [survey]);

  if (surveys.length === 0) {
    return (
      <div className="bg-white border border-gray-200 rounded-xl p-5">
        <h3 className="text-sm font-semibold text-gray-900">问卷汇总报告</h3>
        <p className="text-xs text-gray-400 mt-1">
          还没有可生成的问卷。到「测评管理」导入 .docx 并发布后，这里可以生成汇总报告。
        </p>
      </div>
    );
  }

  const buckets = Object.entries(analysis?.by_segment || {});
  const scaleMax = new Map<string, number | null>();
  for (const dim of survey?.properties.scoring_model?.dimensions || []) {
    scaleMax.set(dim.key, dim.scale_max);
  }

  return (
    <div className="space-y-3">
      <style>{`
        @media print {
          body * { visibility: hidden; }
          #survey-report, #survey-report * { visibility: visible; }
          #survey-report { position: absolute; left: 0; top: 0; width: 100%; }
          .no-print { display: none !important; }
        }
      `}</style>

      <div className="flex flex-wrap items-center justify-between gap-3 no-print">
        <div>
          <h3 className="text-sm font-semibold text-gray-900">问卷汇总报告</h3>
          <p className="text-xs text-gray-400 mt-0.5">可打印或另存为 PDF；数据只统计当前题目版本的作答。</p>
        </div>
        <div className="flex items-center gap-2">
          <select
            value={selectedKey}
            onChange={(e) => { setLoading(true); setError(null); setSelectedKey(e.target.value); }}
            className="text-xs border border-gray-200 rounded-lg px-2 py-1.5"
          >
            {surveys.map((s) => (
              <option key={s._key} value={s._key}>{s.properties.title}</option>
            ))}
          </select>
          <button
            onClick={() => window.print()}
            disabled={!analysis || analysis.n === 0}
            className="px-3 py-1.5 text-xs border border-gray-200 rounded-lg hover:border-gray-400 disabled:opacity-40"
          >
            打印 / 存为 PDF
          </button>
        </div>
      </div>

      {loading && <p className="text-xs text-gray-400">加载中…</p>}
      {error && <p className="text-xs text-[#B23A2E]">{error}</p>}

      {analysis && (
        <div id="survey-report" className="bg-white border border-gray-200 rounded-xl p-8 space-y-6">
          <header className="border-b border-gray-200 pb-4">
            <h1 className="text-xl font-bold text-[#1C1C1C]">{survey?.properties.title || '问卷报告'}</h1>
            <p className="text-xs text-gray-500 mt-1">
              有效作答 {analysis.n} 份 · 生成日期 {new Date().toLocaleDateString('zh-CN')}
              {survey?.properties.source_docx ? ` · 来源：${survey.properties.source_docx}` : ''}
            </p>
            {analysis.skipped_other_version > 0 && (
              <p className="text-xs text-amber-700 mt-1">
                另有 {analysis.skipped_other_version} 份作答的题目版本与当前不一致，未纳入本报告。
              </p>
            )}
          </header>

          {analysis.n === 0 ? (
            <p className="text-sm text-gray-400 py-10 text-center">还没有有效作答，暂无法生成报告。</p>
          ) : (
            <>
              <section>
                <h2 className="text-sm font-semibold text-[#1C1C1C] mb-2">一、维度得分</h2>
                <table className="w-full text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-gray-200">
                      <th className="text-left py-1.5 text-gray-500 font-medium">维度</th>
                      <th className="text-right py-1.5 text-gray-500 font-medium">均值</th>
                      <th className="text-right py-1.5 text-gray-500 font-medium">满分</th>
                      <th className="text-right py-1.5 text-gray-500 font-medium">样本</th>
                    </tr>
                  </thead>
                  <tbody>
                    {Object.entries(analysis.dimensions).map(([key, stat]) => (
                      <tr key={key} className="border-b border-gray-100">
                        <td className="py-1.5 text-gray-800">{stat.name}</td>
                        <td className="py-1.5 text-right text-gray-800">
                          {stat.mean === null ? '—' : stat.mean.toFixed(2)}
                        </td>
                        <td className="py-1.5 text-right text-gray-500">{scaleMax.get(key) ?? '—'}</td>
                        <td className="py-1.5 text-right text-gray-500">{stat.n}</td>
                      </tr>
                    ))}
                    {Object.keys(analysis.dimensions).length === 0 && (
                      <tr><td colSpan={4} className="py-3 text-gray-400">没有均值型维度</td></tr>
                    )}
                  </tbody>
                </table>
              </section>

              {buckets.length > 0 && (
                <section>
                  <h2 className="text-sm font-semibold text-[#1C1C1C] mb-2">二、分层对比</h2>
                  <table className="w-full text-xs border-collapse">
                    <thead>
                      <tr className="border-b border-gray-200">
                        <th className="text-left py-1.5 text-gray-500 font-medium">维度</th>
                        {buckets.map(([bucket]) => {
                          const [segKey, label] = bucket.split('::');
                          return (
                            <th key={bucket} className="text-right py-1.5 px-2 text-gray-500 font-medium whitespace-nowrap">
                              {segKey}·{label || '—'}
                            </th>
                          );
                        })}
                      </tr>
                    </thead>
                    <tbody>
                      {Object.entries(analysis.dimensions).map(([key, dim]) => (
                        <tr key={key} className="border-b border-gray-100">
                          <td className="py-1.5 text-gray-800">{dim.name}</td>
                          {buckets.map(([bucket, dims]) => {
                            const cell = (dims as Record<string, { mean: number | null; n: number }>)[key];
                            return (
                              <td key={bucket} className="py-1.5 px-2 text-right text-gray-800">
                                {cell?.mean === null || cell?.mean === undefined ? '—' : cell.mean.toFixed(2)}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </section>
              )}

              {Object.keys(analysis.distributions || {}).length > 0 && (
                <section>
                  <h2 className="text-sm font-semibold text-[#1C1C1C] mb-2">三、选项分布</h2>
                  <div className="space-y-4">
                    {Object.entries(analysis.distributions).map(([qid, dist]) => {
                      const labels = optionLabels.get(qid);
                      const question = survey?.properties.questions?.find((q) => q.id === qid);
                      return (
                        <div key={qid}>
                          <p className="text-xs text-gray-700 mb-1.5">
                            <span className="text-gray-400 mr-1">{qid}</span>
                            {question?.title || ''}
                          </p>
                          <table className="w-full text-xs border-collapse">
                            <tbody>
                              {Object.entries(dist.rates)
                                .sort((a, b) => b[1] - a[1])
                                .map(([value, rate]) => (
                                  <tr key={value} className="border-b border-gray-50">
                                    <td className="py-1 text-gray-600 w-2/5">{labels?.get(value) || value}</td>
                                    <td className="py-1">
                                      <div className="h-2 bg-gray-100 rounded-full overflow-hidden">
                                        <div className="h-full bg-[#B23A2E]" style={{ width: `${rate * 100}%` }} />
                                      </div>
                                    </td>
                                    <td className="py-1 pl-3 text-right text-gray-700 w-20">
                                      {(rate * 100).toFixed(1)}% ({dist.counts[value]})
                                    </td>
                                  </tr>
                                ))}
                            </tbody>
                          </table>
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}

              {Object.keys(analysis.indicators || {}).length > 0 && (
                <section>
                  <h2 className="text-sm font-semibold text-[#1C1C1C] mb-2">四、关键指标</h2>
                  <div className="space-y-2">
                    {Object.entries(analysis.indicators).map(([key, value]) => {
                      const data = value as {
                        name?: string; type?: string; n?: number;
                        rates?: Record<string, number>; mean?: number | null;
                      };
                      return (
                        <div key={key} className="text-xs text-gray-700">
                          <span className="font-medium">{data.name || key}</span>
                          <span className="text-gray-400 ml-2">n={data.n ?? '—'}</span>
                          {data.type === 'prevalence' && data.rates && (
                            <span className="ml-3 text-gray-600">
                              {Object.entries(data.rates)
                                .map(([opt, rate]) => `${opt} ${(rate * 100).toFixed(0)}%`)
                                .join(' · ')}
                            </span>
                          )}
                          {data.type === 'unknown_ratio' && (
                            <span className="ml-3 text-gray-600">
                              不清楚/不确定占比 {data.mean === null || data.mean === undefined
                                ? '—'
                                : `${(data.mean * 100).toFixed(1)}%`}
                            </span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}
            </>
          )}

          <footer className="border-t border-gray-100 pt-3 text-[10px] text-gray-400">
            口径：只统计状态为已提交、且题目版本与当前问卷一致的作答；分层依据问卷内岗位题的选择，
            不是外部名单字段。题目版本指纹 {analysis.survey_version?.slice(0, 12)}…
          </footer>
        </div>
      )}
    </div>
  );
}
