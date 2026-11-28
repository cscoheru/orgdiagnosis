'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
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
  const [surveysLoading, setSurveysLoading] = useState(true);
  const [surveysError, setSurveysError] = useState<string | null>(null);
  // 项目切换/连续重试时，旧请求的迟到响应不能覆盖新项目的数据。
  const requestIdRef = useRef(0);

  const refreshSurveys = useCallback(async () => {
    const requestId = ++requestIdRef.current;
    setSurveysError(null);
    try {
      const data = await listSurveys(projectId);
      if (requestId !== requestIdRef.current) return;
      setSurveys(data.items || []);
    } catch (e) {
      if (requestId !== requestIdRef.current) return;
      // 不能把加载失败当成「没有问卷」：用户会以为数据被删了。
      setSurveysError(e instanceof Error ? e.message : '加载问卷失败');
    } finally {
      if (requestId === requestIdRef.current) setSurveysLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    setSurveysLoading(true);
    // 切换项目时清掉上一个项目的报告数据，避免显示过期的 OPI 分数。
    setReportData(null);
    refreshSurveys();
  }, [refreshSurveys]);

  // 工具必须先创建才存在：项目里没有 OPI 问卷，就不能出现 OPI 统计/报告，
  // 否则自定义问卷的作答会被错误地带进 OPI 报告查看器。
  const hasOpi = surveys.some((s) => s.properties.template === 'opi');
  const hasCustom = surveys.some((s) => s.properties.template !== 'opi');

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

      {surveysError && (
        <div className="bg-red-50 border border-red-200 rounded-xl px-4 py-3 text-sm text-red-700 flex items-center justify-between gap-3">
          <span>问卷列表加载失败：{surveysError}</span>
          <button
            onClick={() => { setSurveysLoading(true); refreshSurveys(); }}
            className="text-red-600 underline flex-shrink-0"
          >
            重试
          </button>
        </div>
      )}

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
          {hasOpi && <OPIStatsTab projectId={projectId} lastAnalysis={null} />}
          {hasCustom && (
            <SurveyAnalysisPanel
              projectId={projectId}
              heading="导入问卷统计"
              note="来自 Word 问卷的维度得分、选项分布与关键指标"
            />
          )}
          {!surveysLoading && !surveysError && !hasOpi && !hasCustom && <ToolEmptyState />}
        </div>
      )}

      {activeTab === 'team' && (
        <div className="space-y-6">
          {hasOpi && <TeamAnalysis projectId={projectId} />}
          {hasCustom && (
            <SurveyAnalysisPanel
              projectId={projectId}
              heading="问卷分层对比"
              note="按问卷内的岗位题自动分层，不依赖外部名单字段"
            />
          )}
          {!surveysLoading && !surveysError && !hasOpi && !hasCustom && <ToolEmptyState />}
        </div>
      )}

      {activeTab === 'report' && (
        <div className="space-y-6">
          {hasOpi && (
            <OPIReportViewer
              projectId={projectId}
              lastAnalysis={reportData ? {
                converted_scores: reportData.convertedScores,
                consistency: undefined,
              } : null}
              overrideEmployeeName={reportData?.employeeName}
            />
          )}
          {hasCustom && <SurveyReportView projectId={projectId} />}
          {!surveysLoading && !surveysError && !hasOpi && !hasCustom && <ToolEmptyState />}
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

function ToolEmptyState() {
  return (
    <div className="bg-white border border-dashed border-gray-200 rounded-xl p-10 text-center">
      <p className="text-sm text-gray-500">这个项目还没有创建任何测评工具</p>
      <p className="text-xs text-gray-400 mt-1">
        先在「测评管理」里创建或导入问卷，统计与报告才会出现。
      </p>
    </div>
  );
}
