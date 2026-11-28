'use client';

import { REPORT_MAPPINGS } from '@/lib/api/opi-report-mappings';
import type { ProfileDimConfig } from '@/lib/api/opi-report-mappings';

const CATEGORY_META: Record<string, { name: string; color: string; bg: string }> = {
  TS: { name: '思维策略', color: 'text-blue-700', bg: 'bg-blue-50 border-blue-200' },
  FE: { name: '情感与情绪', color: 'text-amber-700', bg: 'bg-amber-50 border-amber-200' },
  RP: { name: '人际关系', color: 'text-green-700', bg: 'bg-green-50 border-green-200' },
};

interface Props {
  convertedScores: Record<string, number>;
  employeeName?: string;
}

export default function ProfileReport({ convertedScores, employeeName }: Props) {
  const dims = REPORT_MAPPINGS.profile.dimensions;
  const grouped: Record<string, ProfileDimConfig[]> = { TS: [], FE: [], RP: [] };
  for (const d of dims) grouped[d.category].push(d);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="bg-white border border-gray-200 rounded-xl p-6">
        <h2 className="text-xl font-bold text-gray-900">OPI 职业个性简介</h2>
        <p className="text-sm text-gray-500 mt-1">
          {employeeName && <span>姓名：{employeeName} · </span>}
          32维度 · 1-10标准分
        </p>
      </div>

      {/* Each category */}
      {['TS', 'FE', 'RP'].map(cat => {
        const meta = CATEGORY_META[cat];
        const catDims = grouped[cat];
        return (
          <div key={cat} className="space-y-3">
            <div className={`rounded-xl p-4 border ${meta.bg}`}>
              <h3 className={`text-base font-bold ${meta.color}`}>{meta.name}</h3>
              <p className="text-xs text-gray-500 mt-0.5">{catDims.length}个维度 · 1(低) - 10(高)</p>
            </div>

            {catDims.map(dim => {
              const score = convertedScores[dim.code] ?? 4.5;
              const pct = Math.max(0, Math.min(100, (score / 10) * 100));
              const isHigh = score >= 5.5;
              const interpretation = isHigh ? dim.high_desc : dim.low_desc;
              const label = isHigh ? dim.high_label : dim.low_label;

              return (
                <div key={dim.code} className="bg-white border border-gray-200 rounded-xl p-4">
                  {/* Dimension header */}
                  <div className="flex items-center justify-between mb-2">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-mono text-gray-400">{dim.code}</span>
                      <span className="text-sm font-semibold text-gray-800">{dim.name}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className={`text-xs px-2 py-0.5 rounded-full ${
                        isHigh ? 'bg-blue-100 text-blue-700' : 'bg-gray-100 text-gray-600'
                      }`}>
                        {label}
                      </span>
                      <span className="text-sm font-bold text-indigo-700">{score}</span>
                    </div>
                  </div>

                  {/* Bar */}
                  <div className="h-2 bg-gray-100 rounded-full overflow-hidden mb-3">
                    <div
                      className={`h-full rounded-full transition-all ${
                        isHigh ? 'bg-indigo-500' : 'bg-gray-400'
                      }`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>

                  {/* Interpretation */}
                  <p className="text-xs text-gray-600 leading-relaxed">{interpretation}</p>
                </div>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}
