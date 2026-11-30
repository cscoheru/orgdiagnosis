'use client';

import { useState, useEffect } from 'react';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000';

interface Props {
  assessmentKey: string;
  onReset: () => void;
}

export default function STARScoreCard({ assessmentKey, onReset }: Props) {
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    fetch(`${API_BASE}/api/v1/assessment/star/${assessmentKey}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((payload) => {
        if (!cancelled) setData(payload?.assessment ?? null);
      })
      .catch(() => {
        if (!cancelled) setData(null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, [assessmentKey]);

  if (loading) {
    return (
      <div className="flex items-center justify-center h-32">
        <div className="w-5 h-5 border-2 border-green-600 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (!data) {
    return (
      <div className="bg-white border border-gray-200 rounded-xl p-6 text-center">
        <p className="text-sm text-gray-500 mb-4">评分完成，请查看评估结果</p>
        <button
          onClick={onReset}
          className="px-4 py-2 text-sm bg-blue-600 text-white rounded-lg hover:bg-blue-700"
        >
          评估下一位
        </button>
      </div>
    );
  }

  const props = data.properties || {};
  const mc = props.management_capabilities || {};
  const pq = props.potential_qualities || {};

  const capColor = (v: string) =>
    v === '具备' ? 'bg-green-100 text-green-700' :
    v === '不足' ? 'bg-yellow-100 text-yellow-700' :
    'bg-red-100 text-red-700';

  const qualColor = (v: number) =>
    v >= 2 ? 'bg-blue-500' :
    v >= 1 ? 'bg-blue-300' :
    'bg-gray-300';

  return (
    <div className="space-y-4">
      <div className="bg-white border border-gray-200 rounded-xl p-5">
        <div className="flex items-center justify-between mb-4">
          <div>
            <h3 className="text-base font-semibold text-gray-800">{props.employee_name} — 四四五评估结果</h3>
            <p className="text-sm text-gray-500">{props.department} · {props.position}</p>
          </div>
          <span className={`px-3 py-1 rounded-full text-sm font-medium ${
            props.talent_type === '开创型' ? 'bg-purple-100 text-purple-700' :
            props.talent_type === '守成型' ? 'bg-blue-100 text-blue-700' :
            props.talent_type === '执行型' ? 'bg-green-100 text-green-700' :
            'bg-gray-100 text-gray-700'
          }`}>
            {props.talent_type}人才
          </span>
        </div>

        {/* Management Level */}
        <div className="mb-4 p-3 bg-gray-50 rounded-lg">
          <div className="text-xs text-gray-500 mb-1">管理站位</div>
          <div className="flex items-center gap-2">
            <span className="text-sm font-medium">{props.management_level}</span>
            <span className={`text-xs px-2 py-0.5 rounded ${
              props.position_match === '站位匹配' ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'
            }`}>
              {props.position_match}
            </span>
            <span className={`text-xs px-2 py-0.5 rounded ${
              props.competency_level === '完全胜任' ? 'bg-green-100 text-green-700' :
              props.competency_level === '基本胜任' ? 'bg-yellow-100 text-yellow-700' :
              'bg-red-100 text-red-700'
            }`}>
              {props.competency_level}
            </span>
          </div>
        </div>

        {/* 4 Capabilities */}
        <div className="grid grid-cols-2 gap-2 mb-4">
          {Object.entries(mc).map(([name, level]) => (
            <div key={name} className="flex items-center justify-between px-3 py-2 rounded-lg bg-gray-50">
              <span className="text-xs text-gray-600">{name}</span>
              <span className={`text-xs px-2 py-0.5 rounded ${capColor(level as string)}`}>{level as string}</span>
            </div>
          ))}
        </div>

        {/* 5 Qualities */}
        <div className="space-y-2 mb-4">
          <div className="text-xs text-gray-500">五项素质</div>
          {Object.entries(pq).map(([name, level]) => (
            <div key={name} className="flex items-center gap-3">
              <span className="text-xs text-gray-600 w-16">{name}</span>
              <div className="flex-1 flex gap-1">
                {[0, 1, 2, 3].map(i => (
                  <div key={i} className={`h-3 flex-1 rounded ${i <= (level as number) ? qualColor(level as number) : 'bg-gray-100'}`} />
                ))}
              </div>
              <span className="text-xs font-medium text-gray-700 w-4">{level as number}级</span>
            </div>
          ))}
        </div>

        {/* Opinion & Suggestion */}
        {props.evaluation_opinion && (
          <div className="p-3 bg-blue-50 rounded-lg mb-2">
            <div className="text-xs text-blue-600 font-medium mb-1">评价意见</div>
            <p className="text-sm text-blue-800">{props.evaluation_opinion}</p>
          </div>
        )}
        {props.deployment_suggestion && (
          <div className="p-3 bg-green-50 rounded-lg">
            <div className="text-xs text-green-600 font-medium mb-1">任用建议</div>
            <p className="text-sm text-green-800">{props.deployment_suggestion}</p>
          </div>
        )}
      </div>

      <div className="flex justify-end">
        <button onClick={onReset} className="px-4 py-2 text-sm bg-blue-600 text-white rounded-lg hover:bg-blue-700">
          评估下一位
        </button>
      </div>
    </div>
  );
}
