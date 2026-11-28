'use client';

interface Props {
  talentDistribution: Record<string, number>;
  total: number;
}

const TALENT_COLORS: Record<string, string> = {
  '开创型': 'bg-purple-500 text-white',
  '守成型': 'bg-blue-500 text-white',
  '执行型': 'bg-green-500 text-white',
  '非人才': 'bg-gray-400 text-white',
};

export default function TalentMapGrid({ talentDistribution, total }: Props) {
  const entries = Object.entries(talentDistribution).filter(([, v]) => v > 0);

  return (
    <div className="bg-white border border-gray-200 rounded-xl p-5">
      <h3 className="text-sm font-semibold text-gray-800 mb-4">人才类型分布</h3>

      <div className="grid grid-cols-2 gap-3 mb-4">
        {entries.map(([type, count]) => (
          <div key={type} className={`rounded-lg p-3 ${TALENT_COLORS[type] || 'bg-gray-200'}`}>
            <div className="text-2xl font-bold">{count}</div>
            <div className="text-sm opacity-80">{type}人才</div>
            <div className="text-xs opacity-60 mt-1">
              {total > 0 ? `${((count / total) * 100).toFixed(1)}%` : ''}
            </div>
          </div>
        ))}
      </div>

      {/* Bar visualization */}
      <div className="flex h-6 rounded-full overflow-hidden bg-gray-100">
        {entries.map(([type, count]) => (
          <div
            key={type}
            className={`${TALENT_COLORS[type]?.split(' ')[0] || 'bg-gray-300'} transition-all`}
            style={{ width: `${total > 0 ? (count / total) * 100 : 0}%` }}
            title={`${type}: ${count}人`}
          />
        ))}
      </div>

      <div className="flex justify-between mt-2">
        {entries.map(([type, count]) => (
          <div key={type} className="flex items-center gap-1">
            <div className={`w-2.5 h-2.5 rounded-sm ${TALENT_COLORS[type]?.split(' ')[0] || 'bg-gray-300'}`} />
            <span className="text-xs text-gray-500">{type} {count}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
