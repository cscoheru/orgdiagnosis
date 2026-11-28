'use client';

import dynamic from 'next/dynamic';
import { REPORT_MAPPINGS, mapDimsToCompetencies, type ReportType } from '@/lib/api/opi-report-mappings';

const ResponsiveContainer = dynamic(() => import('recharts').then(m => m.ResponsiveContainer), { ssr: false });
const RadarChart = dynamic(() => import('recharts').then(m => m.RadarChart), { ssr: false });
const Radar = dynamic(() => import('recharts').then(m => m.Radar), { ssr: false });
const PolarGrid = dynamic(() => import('recharts').then(m => m.PolarGrid), { ssr: false });
const PolarAngleAxis = dynamic(() => import('recharts').then(m => m.PolarAngleAxis), { ssr: false });
const PolarRadiusAxis = dynamic(() => import('recharts').then(m => m.PolarRadiusAxis), { ssr: false });

interface Props {
  convertedScores: Record<string, number>;
  reportType: ReportType;
}

export default function CompetencyReport({ convertedScores, reportType }: Props) {
  const config = REPORT_MAPPINGS.competency_reports[reportType];
  if (!config) return null;

  const competencies = mapDimsToCompetencies(convertedScores, config.dimensions);

  const radarData = competencies.map(c => ({
    name: c.name,
    score: c.score,
    fullMark: 10,
  }));

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="bg-white border border-gray-200 rounded-xl p-6">
        <h2 className="text-xl font-bold text-gray-900">{config.name}</h2>
        <p className="text-sm text-gray-500 mt-1">{config.description}</p>
      </div>

      {/* Radar chart */}
      <div className="bg-white border border-gray-200 rounded-xl p-5">
        <div style={{ width: '100%', height: 380 }}>
          <ResponsiveContainer>
            <RadarChart data={radarData}>
              <PolarGrid />
              <PolarAngleAxis dataKey="name" tick={{ fontSize: 11 }} />
              <PolarRadiusAxis angle={30} domain={[0, 10]} />
              <Radar
                name="能力得分"
                dataKey="score"
                stroke="#4f46e5"
                fill="#4f46e5"
                fillOpacity={0.25}
              />
            </RadarChart>
          </ResponsiveContainer>
        </div>
      </div>

      {/* Competency cards */}
      {competencies.map(comp => {
        const pct = Math.max(0, Math.min(100, (comp.score / 10) * 100));
        const isHigh = comp.score >= 6.5;
        const isMid = comp.score >= 3.5;
        const levelColor = isHigh
          ? 'bg-green-100 text-green-700'
          : isMid ? 'bg-amber-100 text-amber-700' : 'bg-red-100 text-red-700';
        const barColor = isHigh ? 'bg-indigo-500' : isMid ? 'bg-gray-400' : 'bg-red-400';
        const desc = isHigh ? comp.high_desc : comp.low_desc;

        return (
          <div key={comp.code} className="bg-white border border-gray-200 rounded-xl p-5">
            <div className="flex items-center justify-between mb-2">
              <div>
                <span className="text-sm font-semibold text-gray-800">{comp.name}</span>
                <span className="text-xs text-gray-400 ml-2">
                  ({comp.opi_dims.join('+')})
                </span>
              </div>
              <div className="flex items-center gap-2">
                <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${levelColor}`}>
                  {comp.level}
                </span>
                <span className="text-lg font-bold text-indigo-700">{comp.score}</span>
              </div>
            </div>

            <div className="h-2 bg-gray-100 rounded-full overflow-hidden mb-3">
              <div className={`h-full rounded-full ${barColor}`} style={{ width: `${pct}%` }} />
            </div>

            <p className="text-xs text-gray-600 leading-relaxed">{desc}</p>
          </div>
        );
      })}
    </div>
  );
}
