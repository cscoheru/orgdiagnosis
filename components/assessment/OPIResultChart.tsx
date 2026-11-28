'use client';

import dynamic from 'next/dynamic';

const RadarChart = dynamic(() => import('recharts').then(m => m.RadarChart), { ssr: false });
const Radar = dynamic(() => import('recharts').then(m => m.Radar), { ssr: false });
const PolarGrid = dynamic(() => import('recharts').then(m => m.PolarGrid), { ssr: false });
const PolarAngleAxis = dynamic(() => import('recharts').then(m => m.PolarAngleAxis), { ssr: false });
const PolarRadiusAxis = dynamic(() => import('recharts').then(m => m.PolarRadiusAxis), { ssr: false });
const ResponsiveContainer = dynamic(() => import('recharts').then(m => m.ResponsiveContainer), { ssr: false });

interface Props {
  scores: {
    normalized_scores: Record<string, number>;
    ts_category_score: number;
    fe_category_score: number;
    rp_category_score: number;
  };
}

const DIMENSION_NAMES: Record<string, string> = {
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

export default function OPIResultChart({ scores }: Props) {
  const normalized = scores.normalized_scores || {};
  const radarData = Object.entries(normalized).map(([code, value]) => ({
    dimension: DIMENSION_NAMES[code] || code,
    score: value,
    fullMark: 10,
  }));

  const categories = [
    { key: 'ts', label: '思维策略', score: scores.ts_category_score, color: 'text-blue-700 bg-blue-50' },
    { key: 'fe', label: '情感能量', score: scores.fe_category_score, color: 'text-amber-700 bg-amber-50' },
    { key: 'rp', label: '人际关系', score: scores.rp_category_score, color: 'text-green-700 bg-green-50' },
  ];

  return (
    <div className="space-y-4">
      <div className="bg-white border border-gray-200 rounded-xl p-5">
        <h3 className="text-base font-semibold text-gray-800 mb-4">OPI 测评结果</h3>

        {/* Radar chart */}
        <div style={{ width: '100%', height: 400 }}>
          <ResponsiveContainer>
            <RadarChart data={radarData}>
              <PolarGrid />
              <PolarAngleAxis dataKey="dimension" tick={{ fontSize: 10 }} />
              <PolarRadiusAxis angle={30} domain={[0, 10]} />
              <Radar
                name="得分"
                dataKey="score"
                stroke="#4f46e5"
                fill="#4f46e5"
                fillOpacity={0.3}
              />
            </RadarChart>
          </ResponsiveContainer>
        </div>
      </div>

      {/* Category cards */}
      <div className="grid grid-cols-3 gap-3">
        {categories.map(cat => (
          <div key={cat.key} className={`rounded-xl p-4 border ${cat.color}`}>
            <div className="text-sm font-medium opacity-70">{cat.label}</div>
            <div className="text-2xl font-bold mt-1">{cat.score}</div>
            <div className="text-xs opacity-60 mt-1">/ 10</div>
          </div>
        ))}
      </div>
    </div>
  );
}
