'use client';

import { useState, useEffect } from 'react';
import { getTeamSummary, generateReport, listSTARAssessments, listOPIProfiles } from '@/lib/api/assessment-api';
import type { TeamSummary, STARAssessment, OPIProfile } from '@/types/assessment';
import TalentMapGrid from './TalentMapGrid';

interface Props {
  projectId: string;
  sessionId?: string;
}

export default function AssessmentReportTab({ projectId, sessionId }: Props) {
  const [summary, setSummary] = useState<TeamSummary | null>(null);
  const [starItems, setStarItems] = useState<STARAssessment[]>([]);
  const [opiItems, setOpiItems] = useState<OPIProfile[]>([]);
  const [generating, setGenerating] = useState(false);
  const [pptxPath, setPptxPath] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const load = async () => {
      try {
        const [sum, star, opi] = await Promise.all([
          getTeamSummary(projectId, sessionId),
          listSTARAssessments(projectId),
          listOPIProfiles(projectId),
        ]);
        setSummary(sum);
        setStarItems(star.items || []);
        setOpiItems(opi.items || []);
      } catch { /* silent */ }
      finally { setLoading(false); }
    };
    load();
  }, [projectId, sessionId]);

  const handleGenerate = async () => {
    setGenerating(true);
    try {
      const result = await generateReport(
        projectId,
        sessionId || '',
        '客户'
      );
      setPptxPath(result.pptx_path);
    } catch (e) {
      console.error('Report generation failed:', e);
    } finally {
      setGenerating(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center h-32">
        <div className="w-5 h-5 border-2 border-blue-600 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000';

  return (
    <div className="space-y-4">
      {/* Stats overview */}
      <div className="grid grid-cols-4 gap-3">
        <div className="bg-white border border-gray-200 rounded-xl p-4 text-center">
          <div className="text-2xl font-bold text-gray-900">{starItems.length}</div>
          <div className="text-xs text-gray-500">STAR评估人数</div>
        </div>
        <div className="bg-white border border-gray-200 rounded-xl p-4 text-center">
          <div className="text-2xl font-bold text-gray-900">{opiItems.length}</div>
          <div className="text-xs text-gray-500">OPI测评人数</div>
        </div>
        <div className="bg-white border border-gray-200 rounded-xl p-4 text-center">
          <div className="text-2xl font-bold text-green-600">
            {summary?.talent_distribution?.['开创型'] || 0}
          </div>
          <div className="text-xs text-gray-500">开创型人才</div>
        </div>
        <div className="bg-white border border-gray-200 rounded-xl p-4 text-center">
          <div className="text-2xl font-bold text-red-600">
            {summary?.talent_distribution?.['非人才'] || 0}
          </div>
          <div className="text-xs text-gray-500">非人才</div>
        </div>
      </div>

      {/* Talent distribution */}
      {summary && (
        <TalentMapGrid
          talentDistribution={summary.talent_distribution}
          total={summary.star_count}
        />
      )}

      {/* Assessment list */}
      <div className="bg-white border border-gray-200 rounded-xl p-5">
        <h3 className="text-sm font-semibold text-gray-800 mb-3">评估人员列表 ({starItems.length})</h3>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-gray-100">
                <th className="text-left py-2 px-2 text-gray-500 font-medium">姓名</th>
                <th className="text-left py-2 px-2 text-gray-500 font-medium">部门</th>
                <th className="text-left py-2 px-2 text-gray-500 font-medium">站位</th>
                <th className="text-left py-2 px-2 text-gray-500 font-medium">五项素质</th>
                <th className="text-left py-2 px-2 text-gray-500 font-medium">类型</th>
                <th className="text-left py-2 px-2 text-gray-500 font-medium">状态</th>
              </tr>
            </thead>
            <tbody>
              {starItems.map(a => {
                const p = a.properties;
                const pq = p.potential_qualities || {};
                const scores = [pq['主动性'], pq['概念思维'], pq['影响力'], pq['成就导向'], pq['坚韧性']]
                  .filter(v => v !== undefined).join('/');
                return (
                  <tr key={a._key} className="border-b border-gray-50 hover:bg-gray-50">
                    <td className="py-2 px-2 font-medium">{p.employee_name}</td>
                    <td className="py-2 px-2 text-gray-600">{p.department}</td>
                    <td className="py-2 px-2 text-gray-600">{p.management_level || '-'}</td>
                    <td className="py-2 px-2 text-gray-600 font-mono text-xs">{scores || '-'}</td>
                    <td className="py-2 px-2">
                      <span className={`text-xs px-2 py-0.5 rounded ${
                        p.talent_type === '开创型' ? 'bg-purple-100 text-purple-700' :
                        p.talent_type === '守成型' ? 'bg-blue-100 text-blue-700' :
                        p.talent_type === '执行型' ? 'bg-green-100 text-green-700' :
                        'bg-gray-100 text-gray-700'
                      }`}>
                        {p.talent_type || '-'}
                      </span>
                    </td>
                    <td className="py-2 px-2">
                      <span className={`text-xs px-2 py-0.5 rounded ${
                        p.status === 'scored' ? 'bg-green-100 text-green-700' :
                        p.status === 'review' ? 'bg-yellow-100 text-yellow-700' :
                        'bg-gray-100 text-gray-600'
                      }`}>
                        {p.status === 'scored' ? '已评分' : p.status === 'review' ? '待评分' : '提取中'}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Generate report */}
      <div className="bg-white border border-gray-200 rounded-xl p-5">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-sm font-semibold text-gray-800">生成评估报告</h3>
            <p className="text-xs text-gray-500 mt-1">
              汇总所有评估数据，生成PPTX报告
            </p>
          </div>
          <div className="flex gap-2">
            {pptxPath && (
              <a
                href={`${API_BASE}/output/pptx/${pptxPath.split('/').pop()}`}
                target="_blank"
                className="px-4 py-2 text-sm bg-green-600 text-white rounded-lg hover:bg-green-700"
              >
                下载报告
              </a>
            )}
            <button
              onClick={handleGenerate}
              disabled={generating || starItems.length === 0}
              className="px-4 py-2 text-sm bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 disabled:opacity-50"
            >
              {generating ? '生成中...' : '生成PPTX报告'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
