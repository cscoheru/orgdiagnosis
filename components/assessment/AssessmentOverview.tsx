'use client';

import { useState, useEffect, useCallback } from 'react';
import { listSurveys, listSurveyResponses } from '@/lib/api/assessment-api';
import type { Survey, SurveyResponse } from '@/types/assessment';
import SurveyList from './SurveyList';
import CreateSurveyDialog from './CreateSurveyDialog';
import SurveyDetailPage from './SurveyDetailPage';
import OPIStatsTab from './OPIStatsTab';
import OPIReportViewer from './OPIReportViewer';
import TeamAnalysis from './TeamAnalysis';
import SurveyAnalysisPanel from './survey/SurveyAnalysisPanel';
import SurveyReportView from './survey/SurveyReportView';

type TabId = 'surveys' | 'stats' | 'team' | 'report';

const TABS: { id: TabId; name: string }[] = [
  { id: 'surveys', name: '测评管理' },
  { id: 'stats', name: '统计分析' },
  { id: 'team', name: '团队分析' },
  { id: 'report', name: '报告中心' },
];

interface Props {
  projectId: string;
}

export default function AssessmentOverview({ projectId }: Props) {
  const [activeTab, setActiveTab] = useState<TabId>('surveys');
  const [surveys, setSurveys] = useState<Survey[]>([]);
  const [showCreate, setShowCreate] = useState(false);
  const [selectedSurveyId, setSelectedSurveyId] = useState<string | null>(null);
  const [reportData, setReportData] = useState<{
    convertedScores: Record<string, number>;
    employeeName: string;
  } | null>(null);

  const refreshSurveys = useCallback(async () => {
    try {
      const data = await listSurveys(projectId);
      setSurveys(data.items || []);
    } catch { /* ignore */ }
  }, [projectId]);

  useEffect(() => {
    let cancelled = false;
    listSurveys(projectId)
      .then((data) => { if (!cancelled) setSurveys(data.items || []); })
      .catch(() => { /* ignore */ });
    return () => { cancelled = true; };
  }, [projectId]);

  const handleViewReport = useCallback(async (surveyId: string, responseKey: string) => {
    try {
      const data = await listSurveyResponses(surveyId);
      const resp = (data.items || []).find((r: SurveyResponse) => r._key === responseKey);
      if (resp) {
        const props = resp.properties;
        setReportData({
          convertedScores: props.converted_scores || {},
          employeeName: props.participant_name || '',
        });
        setActiveTab('report');
      }
    } catch { /* ignore */ }
  }, []);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold text-gray-900">人才测评</h2>
          <p className="text-sm text-gray-500">问卷管理 · 统计分析 · 报告中心</p>
        </div>
      </div>

      <div className="flex gap-1 bg-gray-100 rounded-xl p-1">
        {TABS.map(tab => (
          <button key={tab.id} onClick={() => setActiveTab(tab.id)}
            className={`flex-1 px-4 py-2.5 rounded-lg text-sm font-medium transition-all ${
              activeTab === tab.id ? 'bg-white text-indigo-700 shadow-sm' : 'text-gray-500 hover:text-gray-700'
            }`}>
            {tab.name}
          </button>
        ))}
      </div>

      {activeTab === 'surveys' && !selectedSurveyId && (
        <SurveyList
          surveys={surveys}
          onRefresh={refreshSurveys}
          onSelect={setSelectedSurveyId}
          onCreateClick={() => setShowCreate(true)}
        />
      )}

      {activeTab === 'surveys' && selectedSurveyId && (
        <SurveyDetailPage
          surveyId={selectedSurveyId}
          projectId={projectId}
          onBack={() => { setSelectedSurveyId(null); refreshSurveys(); }}
          onViewReport={(rkey) => handleViewReport(selectedSurveyId, rkey)}
        />
      )}

      {activeTab === 'stats' && (
        <div className="space-y-6">
          <OPIStatsTab projectId={projectId} lastAnalysis={null} />
          <SurveyAnalysisPanel
            projectId={projectId}
            heading="导入问卷统计"
            note="来自 Word 问卷的维度得分、选项分布与关键指标"
          />
        </div>
      )}

      {activeTab === 'team' && (
        <div className="space-y-6">
          <TeamAnalysis projectId={projectId} />
          <SurveyAnalysisPanel
            projectId={projectId}
            heading="问卷分层对比"
            note="按问卷内的岗位题自动分层，不依赖外部名单字段"
          />
        </div>
      )}

      {activeTab === 'report' && (
        <div className="space-y-6">
          <OPIReportViewer
            projectId={projectId}
            lastAnalysis={reportData ? {
              converted_scores: reportData.convertedScores,
              consistency: undefined,
            } : null}
            overrideEmployeeName={reportData?.employeeName}
          />
          <SurveyReportView projectId={projectId} />
        </div>
      )}

      {showCreate && (
        <CreateSurveyDialog
          projectId={projectId}
          onClose={() => setShowCreate(false)}
          onCreated={refreshSurveys}
        />
      )}
    </div>
  );
}
