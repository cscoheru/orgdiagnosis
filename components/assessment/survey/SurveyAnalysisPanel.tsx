'use client';

import { useEffect, useMemo, useState } from 'react';
import { listSurveys } from '@/lib/api/assessment-api';
import SurveyStatsTab from './SurveyStatsTab';
import type { Survey } from '@/types/assessment';

interface Props {
  projectId: string;
  heading: string;
  note?: string;
}

/**
 * 项目级分析页里的“导入问卷”入口。
 * OPI 的统计/团队分析是基于 32 维度的专用面板，通用问卷走同一套 SurveyStatsTab，
 * 这样两套问卷不会各算各的口径。
 */
export default function SurveyAnalysisPanel({ projectId, heading, note }: Props) {
  const [surveys, setSurveys] = useState<Survey[]>([]);
  const [selectedKey, setSelectedKey] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    listSurveys(projectId)
      .then((data) => {
        if (cancelled) return;
        const customs = (data.items || []).filter(
          (s) => s.properties.template === 'custom' && Boolean(s.properties.scoring_model),
        );
        setSurveys(customs);
        if (customs.length > 0) setSelectedKey(customs[0]._key);
      })
      .catch(() => { if (!cancelled) setSurveys([]); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [projectId]);

  const selected = useMemo(
    () => surveys.find((s) => s._key === selectedKey) || null,
    [surveys, selectedKey],
  );

  if (loading) return null;

  if (surveys.length === 0) {
    return (
      <div className="bg-white border border-gray-200 rounded-xl p-5">
        <h3 className="text-sm font-semibold text-gray-900">{heading}</h3>
        <p className="text-xs text-gray-400 mt-1">
          还没有导入问卷。到「测评管理」创建问卷并上传 .docx 后，这里会自动出现统计结果。
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-gray-900">{heading}</h3>
          {note && <p className="text-xs text-gray-400 mt-0.5">{note}</p>}
        </div>
        <select
          value={selectedKey}
          onChange={(e) => setSelectedKey(e.target.value)}
          className="text-xs border border-gray-200 rounded-lg px-2 py-1.5"
        >
          {surveys.map((s) => (
            <option key={s._key} value={s._key}>{s.properties.title}</option>
          ))}
        </select>
      </div>

      {selected && (
        <SurveyStatsTab
          surveyKey={selected._key}
          scoringModel={selected.properties.scoring_model}
          questions={selected.properties.questions}
        />
      )}
    </div>
  );
}
