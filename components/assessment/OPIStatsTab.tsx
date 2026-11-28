'use client';

import { useState, useEffect, useMemo } from 'react';
import dynamic from 'next/dynamic';
import { listOPIProfiles } from '@/lib/api/assessment-api';
import type { OPIProfile } from '@/types/assessment';

const ResponsiveContainer = dynamic(() => import('recharts').then(m => m.ResponsiveContainer), { ssr: false });
const RadarChart = dynamic(() => import('recharts').then(m => m.RadarChart), { ssr: false });
const Radar = dynamic(() => import('recharts').then(m => m.Radar), { ssr: false });
const PolarGrid = dynamic(() => import('recharts').then(m => m.PolarGrid), { ssr: false });
const PolarAngleAxis = dynamic(() => import('recharts').then(m => m.PolarAngleAxis), { ssr: false });
const PolarRadiusAxis = dynamic(() => import('recharts').then(m => m.PolarRadiusAxis), { ssr: false });

const DIM_NAMES: Record<string, string> = {
  TS1: '逻辑性', TS2: '批判性', TS3: '分析性', TS4: '传统性',
  TS5: '抽象性', TS6: '创新性', TS7: '追求多样性', TS8: '适应性',
  TS9: '前瞻性', TS10: '细节敏感', TS11: '责任性', TS12: '遵从性',
  FE1: '轻松性', FE2: '忧虑性', FE3: '坚韧性', FE4: '乐观性',
  FE5: '信任性', FE6: '自控性', FE7: '精力性', FE8: '竞争性',
  FE9: '成就性', FE10: '果断性',
  RP1: '影响性', RP2: '控制性', RP3: '坦率性', RP4: '独立性',
  RP5: '外向性', RP6: '合群性', RP7: '自信性', RP8: '谦虚性',
  RP9: '民主性', RP10: '关怀性',
};

const CATEGORY_META: Record<string, { label: string; color: string }> = {
  TS: { label: '思维策略', color: 'bg-blue-50 text-blue-800' },
  FE: { label: '情感能量', color: 'bg-amber-50 text-amber-800' },
  RP: { label: '人际关系', color: 'bg-green-50 text-green-800' },
};

type SubTab = 'individual' | 'team';

interface Props {
  projectId: string;
  lastAnalysis: any | null;
}

export default function OPIStatsTab({ projectId, lastAnalysis }: Props) {
  const [subTab, setSubTab] = useState<SubTab>('individual');
  const [profiles, setProfiles] = useState<OPIProfile[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (subTab === 'team') {
      setLoading(true);
      listOPIProfiles(projectId)
        .then(data => setProfiles(data.items || []))
        .catch(() => setProfiles([]))
        .finally(() => setLoading(false));
    }
  }, [subTab, projectId]);

  // ── Individual stats ─────────────────────
  const consistencyRows = useMemo(() => {
    if (!lastAnalysis?.consistency?.dimensions) return [];
    const dims = lastAnalysis.consistency.dimensions;
    return Object.entries(dims).map(([code, info]: [string, any]) => ({
      code,
      name: DIM_NAMES[code] || code,
      positive: info.positive,
      negativeAbs: info.negative_abs,
      inconsistency: info.inconsistency_pct,
      isInconsistent: info.is_inconsistent,
    }));
  }, [lastAnalysis]);

  const convertedRows = useMemo(() => {
    if (!lastAnalysis?.converted_scores) return [];
    return Object.entries(lastAnalysis.converted_scores as Record<string, number>)
      .map(([code, score]) => ({
        code,
        name: DIM_NAMES[code] || code,
        rawScore: lastAnalysis.dimension_scores?.[code] ?? 0,
        converted: score,
      }));
  }, [lastAnalysis]);

  const validity = lastAnalysis?.consistency;

  // ── Team stats ───────────────────────────
  const teamRadarData = useMemo(() => {
    const validProfiles = profiles.filter(p => p.properties?.converted_scores);
    if (validProfiles.length === 0) return [];

    const allCodes = Object.keys(DIM_NAMES);
    return allCodes.map(code => {
      const scores = validProfiles
        .map(p => p.properties.converted_scores?.[code])
        .filter((v): v is number => v !== undefined);
      const avg = scores.length > 0 ? scores.reduce((a, b) => a + b, 0) / scores.length : 0;
      return {
        dimension: DIM_NAMES[code],
        avg: Math.round(avg * 10) / 10,
        count: scores.length,
        fullMark: 10,
      };
    });
  }, [profiles]);

  return (
    <div className="space-y-4">
      {/* Sub-tab switcher */}
      <div className="flex gap-1 bg-gray-100 rounded-lg p-1 w-fit">
        {([
          { id: 'individual' as SubTab, label: '个人统计' },
          { id: 'team' as SubTab, label: '团队统计' },
        ]).map(t => (
          <button
            key={t.id}
            onClick={() => setSubTab(t.id)}
            className={`px-4 py-1.5 text-sm rounded-md font-medium transition-colors ${
              subTab === t.id
                ? 'bg-white text-indigo-700 shadow-sm'
                : 'text-gray-500 hover:text-gray-700'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* ── Individual ─────────────────────── */}
      {subTab === 'individual' && (
        <>
          {!lastAnalysis ? (
            <div className="bg-white border border-gray-200 rounded-xl p-8 text-center">
              <p className="text-gray-500 text-sm">请先完成测评，才能查看个人统计分析</p>
            </div>
          ) : (
            <>
              {/* Validity banner */}
              <div className={`rounded-xl p-4 border ${
                validity?.is_valid
                  ? 'bg-green-50 border-green-200 text-green-800'
                  : 'bg-red-50 border-red-200 text-red-800'
              }`}>
                <div className="flex items-center gap-2">
                  <span className="text-lg">{validity?.is_valid ? '✓' : '✗'}</span>
                  <div>
                    <div className="font-medium">{validity?.validity_note}</div>
                    <div className="text-sm mt-0.5">
                      不一致维度: {validity?.inconsistent_count}个 ·
                      &gt;50%维度: {validity?.over50_count}个
                    </div>
                  </div>
                </div>
              </div>

              {/* Consistency table */}
              <div className="bg-white border border-gray-200 rounded-xl overflow-hidden">
                <div className="px-5 py-3 border-b border-gray-100">
                  <h3 className="text-sm font-semibold text-gray-800">一致性/信度分析</h3>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="text-left text-gray-500 border-b border-gray-100">
                        <th className="px-5 py-2 font-medium">维度</th>
                        <th className="px-5 py-2 font-medium">正选</th>
                        <th className="px-5 py-2 font-medium">负选</th>
                        <th className="px-5 py-2 font-medium">不一致性</th>
                        <th className="px-5 py-2 font-medium">状态</th>
                      </tr>
                    </thead>
                    <tbody>
                      {consistencyRows.map(row => (
                        <tr key={row.code} className="border-b border-gray-50 hover:bg-gray-50">
                          <td className="px-5 py-2">
                            <span className="font-mono text-xs text-gray-400 mr-2">{row.code}</span>
                            {row.name}
                          </td>
                          <td className="px-5 py-2 text-blue-600">{row.positive}</td>
                          <td className="px-5 py-2 text-red-600">{row.negativeAbs}</td>
                          <td className="px-5 py-2 font-mono">{row.inconsistency}</td>
                          <td className="px-5 py-2">
                            {row.isInconsistent ? (
                              <span className="px-2 py-0.5 rounded-full text-xs bg-red-100 text-red-700">不一致</span>
                            ) : (
                              <span className="px-2 py-0.5 rounded-full text-xs bg-green-100 text-green-700">一致</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* TANH converted scores */}
              <div className="bg-white border border-gray-200 rounded-xl overflow-hidden">
                <div className="px-5 py-3 border-b border-gray-100">
                  <h3 className="text-sm font-semibold text-gray-800">TANH 标准分转化 (1-10)</h3>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-0 divide-y md:divide-y-0 md:divide-x divide-gray-100">
                  {['TS', 'FE', 'RP'].map(cat => {
                    const meta = CATEGORY_META[cat];
                    const rows = convertedRows.filter(r => r.code.startsWith(cat));
                    return (
                      <div key={cat} className="p-4">
                        <div className={`inline-block px-2 py-0.5 rounded text-xs font-medium mb-3 ${meta.color}`}>
                          {meta.label}
                        </div>
                        <div className="space-y-1.5">
                          {rows.map(r => (
                            <div key={r.code} className="flex items-center justify-between">
                              <span className="text-xs text-gray-600">{r.name}</span>
                              <div className="flex items-center gap-2">
                                <span className="text-xs text-gray-400 font-mono">
                                  ({r.rawScore > 0 ? '+' : ''}{r.rawScore})
                                </span>
                                <span className="text-sm font-semibold text-indigo-700 w-8 text-right">
                                  {r.converted}
                                </span>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </>
          )}
        </>
      )}

      {/* ── Team ──────────────────────────── */}
      {subTab === 'team' && (
        <>
          {loading ? (
            <div className="flex items-center justify-center h-32">
              <div className="w-5 h-5 border-2 border-blue-600 border-t-transparent rounded-full animate-spin" />
            </div>
          ) : profiles.length === 0 ? (
            <div className="bg-white border border-gray-200 rounded-xl p-8 text-center">
              <p className="text-gray-500 text-sm">暂无团队测评数据</p>
            </div>
          ) : (
            <>
              {/* Team summary */}
              <div className="bg-white border border-gray-200 rounded-xl p-5">
                <div className="flex items-center justify-between mb-2">
                  <h3 className="text-sm font-semibold text-gray-800">团队维度均值</h3>
                  <span className="text-xs text-gray-500">{profiles.length} 份有效测评</span>
                </div>
                <div style={{ width: '100%', height: 450 }}>
                  <ResponsiveContainer>
                    <RadarChart data={teamRadarData}>
                      <PolarGrid />
                      <PolarAngleAxis dataKey="dimension" tick={{ fontSize: 9 }} />
                      <PolarRadiusAxis angle={30} domain={[0, 10]} />
                      <Radar
                        name="团队均值"
                        dataKey="avg"
                        stroke="#4f46e5"
                        fill="#4f46e5"
                        fillOpacity={0.25}
                      />
                    </RadarChart>
                  </ResponsiveContainer>
                </div>
              </div>

              {/* Team dimension table */}
              <div className="bg-white border border-gray-200 rounded-xl overflow-hidden">
                <div className="px-5 py-3 border-b border-gray-100">
                  <h3 className="text-sm font-semibold text-gray-800">维度均值明细</h3>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="text-left text-gray-500 border-b border-gray-100">
                        <th className="px-5 py-2 font-medium">类别</th>
                        <th className="px-5 py-2 font-medium">维度</th>
                        <th className="px-5 py-2 font-medium">均值</th>
                        <th className="px-5 py-2 font-medium">人数</th>
                      </tr>
                    </thead>
                    <tbody>
                      {teamRadarData.map(row => {
                        const cat = Object.entries(DIM_NAMES).find(([, v]) => v === row.dimension)?.[0]?.slice(0, 2) || '';
                        const meta = CATEGORY_META[cat];
                        return (
                          <tr key={row.dimension} className="border-b border-gray-50 hover:bg-gray-50">
                            <td className="px-5 py-2">
                              {meta && (
                                <span className={`px-2 py-0.5 rounded text-xs font-medium ${meta.color}`}>
                                  {meta.label}
                                </span>
                              )}
                            </td>
                            <td className="px-5 py-2">{row.dimension}</td>
                            <td className="px-5 py-2 font-semibold text-indigo-700">{row.avg}</td>
                            <td className="px-5 py-2 text-gray-500">{row.count}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
