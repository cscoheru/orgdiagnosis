'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import {
  getSurveyDetail, listParticipants, listSurveyResponses, getSurveyResponse,
  getSurveyStats,
  publishSurvey, closeSurvey, reopenSurvey, unpublishSurvey,
} from '@/lib/api/assessment-api';
import type { Survey, SurveyParticipant, SurveyResponse, SurveyStats } from '@/types/assessment';
import ParticipantManager from './ParticipantManager';
import ImportWizard from './survey/ImportWizard';
import QuestionEditor from './survey/QuestionEditor';
import ScaleEditor from './survey/ScaleEditor';
import RosterImport from './survey/RosterImport';
import SendCenter from './survey/SendCenter';
import SurveyStatsTab from './survey/SurveyStatsTab';
import ResponseDetailView from './survey/ResponseDetailView';
import { formatServerTime } from '@/lib/utils/datetime';

interface Props {
  surveyId: string;
  projectId: string;
  onBack: () => void;
  onViewReport: (responseKey: string) => void;
}

type SubTab = 'questions' | 'participants' | 'send' | 'tracking' | 'results' | 'stats';

export default function SurveyDetailPage({ surveyId, projectId, onBack, onViewReport }: Props) {
  const [survey, setSurvey] = useState<Survey | null>(null);
  const [stats, setStats] = useState<SurveyStats | null>(null);
  const [participants, setParticipants] = useState<SurveyParticipant[]>([]);
  const [responses, setResponses] = useState<SurveyResponse[]>([]);
  const [activeTab, setActiveTab] = useState<SubTab>('participants');
  const [reimporting, setReimporting] = useState(false);
  const [editorSection, setEditorSection] = useState<'questions' | 'scale'>('questions');
  const [statusBusy, setStatusBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [selectedResponse, setSelectedResponse] = useState<SurveyResponse | null>(null);

  const initialisedRef = useRef(false);

  const refresh = useCallback(async () => {
    try {
      const [detail, pRes, rRes] = await Promise.all([
        getSurveyDetail(surveyId),
        listParticipants(surveyId),
        listSurveyResponses(surveyId),
      ]);
      setSurvey(detail.survey);
      setStats(detail.stats);
      setParticipants(pRes.items || []);
      setResponses(rRes.items || []);
      setLoadError(null);
    } catch (e) {
      // 不吞错误：静默 catch 会让 !survey 永远成立，页面卡死在 loading 动画上
      setLoadError(e instanceof Error ? e.message : '加载问卷失败');
    }
  }, [surveyId]);

  useEffect(() => {
    setLoading(true);
    setLoadError(null);
    refresh().finally(() => setLoading(false));
  }, [refresh]);

  // 第一次加载时决定默认停在哪个页签：通用问卷刚创建还没题目，直接进导入向导
  useEffect(() => {
    if (!survey || initialisedRef.current) return;
    initialisedRef.current = true;
    const props = survey.properties;
    if (props.template === 'custom' && (props.questions?.length ?? 0) === 0) {
      setActiveTab('questions');
    }
  }, [survey]);

  // 「完成追踪」页签开着时每 30 秒自动刷新：问卷发出去以后不用手点也能看到新增作答。
  // 只拉统计（不动 participants / 整份作答列表），避免每 30 秒把几百份作答全拖一遍。
  useEffect(() => {
    if (activeTab !== 'tracking') return;
    const timer = setInterval(() => {
      void getSurveyStats(surveyId).then(setStats).catch(() => { /* 轮询失败不打扰页面 */ });
    }, 30_000);
    return () => clearInterval(timer);
  }, [activeTab, surveyId]);

  // 自定义问卷的作答详情：与 OPI 报告完全分开，避免点开问卷作答却进了 OPI 报告。
  const openResponse = useCallback(async (responseKey: string) => {
    try {
      const data = await getSurveyResponse(surveyId, responseKey);
      setSelectedResponse(data.response);
      setActionError(null);
    } catch (e) {
      setActionError(e instanceof Error ? e.message : '加载作答失败');
    }
  }, [surveyId]);

  if (loading || !survey) {
    if (!loading && loadError) {
      return (
        <div className="bg-white border border-gray-200 rounded-xl p-8 text-center space-y-3">
          <p className="text-sm text-[#B23A2E]">{loadError}</p>
          <div className="flex justify-center gap-2">
            <button
              onClick={() => { setLoading(true); refresh().finally(() => setLoading(false)); }}
              className="px-3 py-1.5 text-xs border border-gray-200 rounded-lg hover:border-gray-400"
            >
              重试
            </button>
            <button onClick={onBack} className="px-3 py-1.5 text-xs text-gray-500 hover:text-gray-800">
              返回列表
            </button>
          </div>
        </div>
      );
    }
    return (
      <div className="flex items-center justify-center h-32">
        <div className="w-5 h-5 border-2 border-blue-600 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  const p = survey.properties;
  const statusMeta: Record<string, { label: string; color: string }> = {
    draft: { label: '草稿', color: 'text-gray-600 bg-gray-100' },
    published: { label: '已发布', color: 'text-green-700 bg-green-100' },
    closed: { label: '已关闭', color: 'text-red-700 bg-red-100' },
  };
  const sm = statusMeta[p.status] || statusMeta.draft;
  // 未知模板按通用问卷处理：旧数据/被 PATCH 过的问卷可能没有 template，
  // 用 `=== 'custom'` 会让它们落进 OPI 分支，而项目里根本没有 OPI 工具。
  const isCustom = p.template !== 'opi';
  const hasQuestions = (p.questions?.length ?? 0) > 0;
  // 结构（题目/章节/量表）只在草稿可改：发布后改题会让在线填答和已收作答
  // 处在两个版本。要改就先「取消发布」，改完再发布。
  const canEditStructure = p.status === 'draft';

  if (selectedResponse && (selectedResponse.properties.template || p.template) !== 'opi') {
    return (
      <ResponseDetailView
        survey={survey}
        response={selectedResponse}
        onBack={() => setSelectedResponse(null)}
      />
    );
  }

  const subTabs: SubTab[] = isCustom
    ? ['questions', 'participants', 'send', 'tracking', 'results', 'stats']
    : ['participants', 'tracking', 'results'];

  const tabLabels: Record<SubTab, string> = {
    questions: '题目与量表',
    participants: '参与者',
    send: '发放',
    tracking: '完成追踪',
    results: '作答结果',
    stats: '统计分析',
  };

  const handleStatus = async (action: 'publish' | 'close' | 'reopen' | 'unpublish') => {
    setStatusBusy(true);
    setActionError(null);
    try {
      if (action === 'publish') await publishSurvey(surveyId);
      else if (action === 'close') await closeSurvey(surveyId);
      else if (action === 'reopen') await reopenSurvey(surveyId);
      else await unpublishSurvey(surveyId);
      await refresh();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : '操作失败');
    } finally {
      setStatusBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      {actionError && (
        <div className="bg-red-50 border border-red-200 rounded-xl px-4 py-3 text-sm text-red-700 flex items-start justify-between gap-3">
          <span>{actionError}</span>
          <button
            onClick={() => setActionError(null)}
            className="text-red-400 hover:text-red-600 flex-shrink-0"
            aria-label="关闭提示"
          >
            ×
          </button>
        </div>
      )}
      {/* Header */}
      <div className="flex items-center gap-3">
        <button onClick={onBack} className="text-sm text-gray-500 hover:text-gray-700">&larr; 返回</button>
      </div>
      <div className="bg-white border border-gray-200 rounded-xl p-5">
        <div className="flex items-start justify-between gap-3 mb-2">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg font-bold text-gray-900">{p.title}</h2>
            <span className={`text-xs px-2 py-0.5 rounded-full ${sm.color}`}>{sm.label}</span>
            <span className="text-xs px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-600">
              {isCustom ? '导入问卷' : 'OPI 职业个性'}
            </span>
            {isCustom && p.anonymous && (
              <span className="text-xs px-2 py-0.5 rounded-full bg-gray-100 text-gray-600">匿名</span>
            )}
          </div>
          <div className="flex gap-2 flex-shrink-0">
            {p.status === 'draft' && (
              <button
                onClick={() => handleStatus('publish')}
                disabled={statusBusy || (isCustom && !hasQuestions)}
                title={isCustom && !hasQuestions ? '先导入问卷题目' : undefined}
                className="px-3 py-1 text-xs text-green-700 bg-green-50 rounded-lg hover:bg-green-100 disabled:opacity-40"
              >
                发布
              </button>
            )}
            {p.status === 'published' && (
              <>
                <button
                  onClick={() => handleStatus('close')}
                  disabled={statusBusy}
                  className="px-3 py-1 text-xs text-amber-700 bg-amber-50 rounded-lg hover:bg-amber-100 disabled:opacity-50"
                >
                  关闭
                </button>
                {isCustom && (
                  <button
                    onClick={() => handleStatus('unpublish')}
                    disabled={statusBusy}
                    title="回到草稿后可修改题目；取消期间填写链接暂不可作答，已收作答保留"
                    className="px-3 py-1 text-xs text-gray-600 bg-gray-100 rounded-lg hover:bg-gray-200 disabled:opacity-50"
                  >
                    取消发布
                  </button>
                )}
              </>
            )}
            {p.status === 'closed' && (
              <>
                <button
                  onClick={() => handleStatus('reopen')}
                  disabled={statusBusy}
                  title="重新打开后可以继续收集作答；已收作答保留"
                  className="px-3 py-1 text-xs text-green-700 bg-green-50 rounded-lg hover:bg-green-100 disabled:opacity-50"
                >
                  重新打开
                </button>
                {isCustom && (
                  <button
                    onClick={() => handleStatus('unpublish')}
                    disabled={statusBusy}
                    title="回到草稿后可修改题目；已收作答保留，改完重新发布即可继续收集"
                    className="px-3 py-1 text-xs text-gray-600 bg-gray-100 rounded-lg hover:bg-gray-200 disabled:opacity-50"
                  >
                    取消发布
                  </button>
                )}
              </>
            )}
          </div>
        </div>
        {p.description && <p className="text-sm text-gray-500">{p.description}</p>}
        {stats && (p.anonymous ? (
          <div className="flex gap-6 mt-3">
            <div className="text-center">
              <div className="text-xl font-bold text-green-600">{stats.submitted_responses ?? 0}</div>
              <div className="text-xs text-gray-400">已提交作答</div>
            </div>
            <div className="text-center">
              <div className="text-xl font-bold text-gray-800">{stats.anonymous_submitted ?? 0}</div>
              <div className="text-xs text-gray-400">匿名作答</div>
            </div>
            <p className="text-xs text-gray-400 self-center max-w-xs leading-relaxed">
              匿名问卷不建立名单，人头统计不适用；完成情况以实际提交的作答为准。
            </p>
          </div>
        ) : (
          <div className="flex gap-6 mt-3">
            <div className="text-center">
              <div className="text-xl font-bold text-gray-800">{stats.total}</div>
              <div className="text-xs text-gray-400">总人数</div>
            </div>
            <div className="text-center">
              <div className="text-xl font-bold text-green-600">{stats.completed}</div>
              <div className="text-xs text-gray-400">已完成</div>
            </div>
            <div className="text-center">
              <div className="text-xl font-bold text-blue-600">{stats.in_progress}</div>
              <div className="text-xs text-gray-400">进行中</div>
            </div>
            <div className="text-center">
              <div className="text-xl font-bold text-gray-400">{stats.invited}</div>
              <div className="text-xs text-gray-400">未开始</div>
            </div>
            <div className="text-center">
              <div className="text-xl font-bold text-indigo-700">{(stats.completion_rate * 100).toFixed(0)}%</div>
              <div className="text-xs text-gray-400">完成率</div>
            </div>
          </div>
        ))}
      </div>

      {/* Sub-tabs */}
      <div className="flex gap-1 bg-gray-100 p-1 rounded-lg overflow-x-auto">
        {subTabs.map(tab => {
          return (
            <button
              key={tab}
              onClick={() => setActiveTab(tab)}
              className={`flex-1 px-3 py-1.5 text-sm rounded-md transition-colors whitespace-nowrap ${
                activeTab === tab ? 'bg-white shadow text-gray-800 font-medium' : 'text-gray-500 hover:text-gray-700'
              }`}
            >
              {tabLabels[tab]}
            </button>
          );
        })}
      </div>

      {/* Tab content */}
      {activeTab === 'questions' && isCustom && (
        <div className="space-y-4">
          {!canEditStructure && (
            <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-3 text-sm text-amber-800 leading-relaxed">
              问卷已{p.status === 'closed' ? '关闭' : '发布'}，题目结构已锁定，避免在线填答与已收作答出现版本差异。
              需要修改请先点右上角「取消发布」回到草稿；取消期间填写链接暂不可作答，已收作答会保留。
            </div>
          )}
          {!hasQuestions || reimporting ? (
            canEditStructure ? (
              <ImportWizard
                projectId={projectId || p.project_id}
                mode={hasQuestions ? 'reimport' : 'create'}
                surveyKey={surveyId}
                initialNumbering={p.numbering}
                onDone={async () => { setReimporting(false); await refresh(); }}
                onCancel={hasQuestions ? () => setReimporting(false) : undefined}
              />
            ) : (
              <div className="bg-white border border-gray-200 rounded-xl p-6 text-sm text-gray-500 text-center">
                当前问卷不是草稿，题目结构已锁定。先「取消发布」回到草稿，再导入或编辑题目。
              </div>
            )
          ) : (
            <>
              <div className="bg-white border border-gray-200 rounded-xl px-4 py-3">
                <div className="flex items-center justify-between">
                  <p className="text-xs text-gray-500">
                    {p.source_docx ? `来源：${p.source_docx}` : '通用问卷'}
                    {p.import_warnings?.length ? ` · 导入时 ${p.import_warnings.length} 处待核对` : ''}
                  </p>
                  {canEditStructure && (
                    <button
                      onClick={() => setReimporting(true)}
                      className="text-xs text-gray-500 hover:text-gray-800"
                    >
                      重新导入 Word
                    </button>
                  )}
                </div>
                {/* 只给条数等于没给：结构问题降级为告警后，这里是唯一的核对入口 */}
                {p.import_warnings && p.import_warnings.length > 0 && (
                  <ul className="mt-2 pt-2 space-y-0.5 border-t border-gray-100">
                    {p.import_warnings.slice(0, 8).map((w: string, i: number) => (
                      <li key={i} className="text-xs text-amber-700 leading-relaxed">· {w}</li>
                    ))}
                    {p.import_warnings.length > 8 && (
                      <li className="text-xs text-gray-400">
                        …另有 {p.import_warnings.length - 8} 条
                      </li>
                    )}
                  </ul>
                )}
              </div>
              <div className="bg-white border border-gray-200 rounded-xl p-1">
                <div className="flex gap-1 bg-gray-100 p-1 rounded-lg mb-3">
                  {(['questions', 'scale'] as const).map((section) => (
                    <button
                      key={section}
                      onClick={() => setEditorSection(section)}
                      className={`flex-1 px-3 py-1.5 text-xs rounded-md transition-colors ${
                        editorSection === section
                          ? 'bg-white shadow text-gray-800 font-medium'
                          : 'text-gray-500 hover:text-gray-700'
                      }`}
                    >
                      {section === 'questions' ? '题目' : '量表'}
                    </button>
                  ))}
                </div>
                <div className="px-3 pb-3">
                  {editorSection === 'questions' ? (
                    <QuestionEditor
                      surveyKey={surveyId}
                      questions={p.questions || []}
                      sections={p.sections || []}
                      numbering={p.numbering}
                      readOnly={!canEditStructure}
                      onSaved={() => refresh()}
                      onNumberingSaved={() => refresh()}
                    />
                  ) : p.scoring_model ? (
                    <fieldset
                      disabled={!canEditStructure}
                      className={canEditStructure ? undefined : 'opacity-70'}
                    >
                      <ScaleEditor
                        surveyKey={surveyId}
                        questions={p.questions || []}
                        scoringModel={p.scoring_model}
                        onSaved={() => refresh()}
                      />
                    </fieldset>
                  ) : (
                    <p className="text-xs text-gray-400 py-6 text-center">
                      还没有量表。先保存题目，再点「按题目重新生成」。
                    </p>
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {activeTab === 'participants' && (
        <div className="space-y-4">
          {isCustom && p.anonymous && (
            <div className="bg-blue-50 border border-blue-100 rounded-xl px-4 py-3 text-sm text-blue-800 leading-relaxed">
              匿名问卷不建立名单：作答以「匿名」记录，不会出现在参与者列表。
              已完成 <strong>{stats?.submitted_responses ?? 0}</strong> 份，请到「作答结果」查看时间与内容。
            </div>
          )}
          {isCustom && !p.anonymous && (
            <RosterImport surveyKey={surveyId} onImported={refresh} />
          )}
          <ParticipantManager
            surveyId={surveyId}
            participants={participants}
            status={p.status}
            onRefresh={refresh}
          />
        </div>
      )}

      {activeTab === 'send' && isCustom && (
        <SendCenter
          surveyKey={surveyId}
          title={p.title}
          anonymous={p.anonymous}
          deadline={p.deadline}
          participants={participants}
          onRefresh={refresh}
        />
      )}

      {activeTab === 'tracking' && stats && (
        <TrackingView stats={stats} participants={participants} anonymous={!!p.anonymous} />
      )}

      {activeTab === 'results' && (
        <ResultsView
          responses={responses}
          surveyTemplate={p.template}
          onViewResponse={openResponse}
          onViewReport={onViewReport}
        />
      )}

      {activeTab === 'stats' && isCustom && (
        <SurveyStatsTab
          surveyKey={surveyId}
          scoringModel={p.scoring_model}
          questions={p.questions}
        />
      )}
    </div>
  );
}


function TrackingView({
  stats, participants, anonymous,
}: {
  stats: SurveyStats;
  participants: SurveyParticipant[];
  anonymous: boolean;
}) {
  const zoneEntries = Object.entries(stats.by_zone || {}).sort(
    (a, b) => b[1].submitted - a[1].submitted || a[0].localeCompare(b[0], 'zh-CN'),
  );
  const totalSubmitted = stats.submitted_responses ?? 0;

  // 人群题（默认 S1 岗位类别）：直接看每一类人各交了多少份，不用等全部收齐再看分布。
  const segment = stats.segment_question_id
    ? stats.by_question?.[stats.segment_question_id]
    : undefined;
  // 其他单选题的分布放进折叠区，默认不占版面；全为 0 的题先不显示。
  const otherBreakdowns = Object.values(stats.by_question || {})
    .filter(b => b.question_id !== segment?.question_id)
    .filter(b => b.options.some(o => o.count > 0));
  const dayEntries = Object.entries(stats.by_day || {}).sort((a, b) => a[0].localeCompare(b[0]));
  const dayMax = Math.max(1, ...dayEntries.map(([, n]) => n));
  const duration = stats.duration;
  const medianLabel = duration?.median_seconds == null
    ? ''
    : duration.median_seconds < 60
      ? `${Math.round(duration.median_seconds)} 秒`
      : `${(duration.median_seconds / 60).toFixed(1)} 分钟`;

  // Recent completions
  const recentCompletions = participants
    .filter(p => p.properties.status === 'completed' && p.properties.completed_at)
    .sort((a, b) => b.properties.completed_at!.localeCompare(a.properties.completed_at!))
    .slice(0, 10);

  return (
    <div className="space-y-4">
      {/* Overall */}
      <div className="bg-white border border-gray-200 rounded-xl p-4">
        {anonymous ? (
          <>
            <div className="flex items-center justify-between mb-1">
              <span className="text-sm font-medium text-gray-700">已提交作答</span>
              <span className="text-sm font-bold text-indigo-700">{totalSubmitted} 份</span>
            </div>
            <p className="text-xs text-gray-400 leading-relaxed">
              匿名问卷不建立名单，无法计算「已作答 / 总人数」。导入名单并改为署名发放后，
              这里会显示每个片区的完成率。
            </p>
          </>
        ) : (
          <>
            <div className="flex items-center justify-between mb-2">
              <span className="text-sm font-medium text-gray-700">整体完成率</span>
              <span className="text-sm font-bold text-indigo-700">{(stats.completion_rate * 100).toFixed(1)}%</span>
            </div>
            <div className="h-3 bg-gray-100 rounded-full overflow-hidden">
              <div className="h-full bg-indigo-500 rounded-full transition-all" style={{ width: `${stats.completion_rate * 100}%` }} />
            </div>
            <p className="text-xs text-gray-400 mt-2">已完成 {stats.completed} / 总人数 {stats.total}</p>
          </>
        )}
      </div>

      {/* 按人群（岗位类别）：五类人各交了多少份，随提交实时变化 */}
      {segment && (
        <div className="bg-white border border-gray-200 rounded-xl p-4">
          <div className="flex items-baseline justify-between mb-1">
            <h3 className="text-sm font-semibold text-gray-800">按岗位人群</h3>
            <span className="text-xs text-gray-400">已提交 {totalSubmitted} 份</span>
          </div>
          <p className="text-xs text-gray-400 mb-3">
            {segment.title}　只统计已提交的作答；没选这题的单列在下方。
          </p>
          <div className="space-y-3">
            {segment.options.map(o => {
              const ratio = totalSubmitted > 0 ? o.count / totalSubmitted : 0;
              return (
                <div key={o.value}>
                  <div className="flex items-center justify-between mb-1 gap-3">
                    <span className="text-sm text-gray-700 truncate">{o.label}</span>
                    <span className="text-xs text-gray-500 flex-shrink-0">
                      {o.count} 份 · 占 {(ratio * 100).toFixed(1)}%
                    </span>
                  </div>
                  <div className="h-2 bg-gray-100 rounded-full overflow-hidden">
                    <div className="h-full bg-indigo-500 rounded-full" style={{ width: `${Math.min(ratio * 100, 100)}%` }} />
                  </div>
                </div>
              );
            })}
          </div>
          {segment.unanswered > 0 && (
            <p className="text-xs text-gray-400 mt-3">未作答/不在选项内：{segment.unanswered} 份</p>
          )}
        </div>
      )}

      {/* 每日提交：看催收节奏，判断还剩几天需要补推动 */}
      {dayEntries.length > 0 && (
        <div className="bg-white border border-gray-200 rounded-xl p-4">
          <h3 className="text-sm font-semibold text-gray-800 mb-3">每日提交</h3>
          <div className="space-y-2">
            {dayEntries.map(([day, n]) => (
              <div key={day} className="flex items-center gap-3">
                <span className="text-xs text-gray-500 w-24 flex-shrink-0">{day}</span>
                <div className="flex-1 h-2 bg-gray-100 rounded-full overflow-hidden">
                  <div className="h-full bg-green-500 rounded-full" style={{ width: `${(n / dayMax) * 100}%` }} />
                </div>
                <span className="text-xs text-gray-600 w-10 text-right flex-shrink-0">{n} 份</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 答题时长：秒填的人会落在前两桶，是催收/改题的直接依据 */}
      {duration && duration.n > 0 && (
        <div className="bg-white border border-gray-200 rounded-xl p-4">
          <div className="flex items-baseline justify-between mb-1">
            <h3 className="text-sm font-semibold text-gray-800">答题时长</h3>
            <span className="text-xs text-gray-400">中位数 {medianLabel}</span>
          </div>
          <p className="text-xs text-gray-400 mb-3">
            用于识别秒填与敷衍作答；按填答人本机计时，续答接着算（上限 4 小时）。
          </p>
          <div className="space-y-2">
            {duration.buckets.map(b => {
              const ratio = duration.n > 0 ? b.count / duration.n : 0;
              return (
                <div key={b.key} className="flex items-center gap-3">
                  <span className="text-xs text-gray-500 w-24 flex-shrink-0">{b.label}</span>
                  <div className="flex-1 h-2 bg-gray-100 rounded-full overflow-hidden">
                    <div className="h-full bg-amber-500 rounded-full" style={{ width: `${ratio * 100}%` }} />
                  </div>
                  <span className="text-xs text-gray-600 w-10 text-right flex-shrink-0">{b.count} 份</span>
                </div>
              );
            })}
          </div>
          {duration.unknown > 0 && (
            <p className="text-xs text-gray-400 mt-3">未计时：{duration.unknown} 份（旧数据或时长异常）</p>
          )}
        </div>
      )}

      {/* 其他单选题分布：默认收起，需要时展开 */}
      {otherBreakdowns.length > 0 && (
        <details className="bg-white border border-gray-200 rounded-xl p-4">
          <summary className="text-sm font-semibold text-gray-800 cursor-pointer select-none">
            其他题目分布（{otherBreakdowns.length} 题）
          </summary>
          <div className="mt-3 space-y-4">
            {otherBreakdowns.map(b => (
              <div key={b.question_id}>
                <p className="text-xs font-medium text-gray-600 mb-1">{b.title}</p>
                <div className="flex flex-wrap gap-x-4 gap-y-1">
                  {b.options.map(o => (
                    <span key={o.value} className="text-xs text-gray-500">
                      {o.label} <strong className="text-gray-800">{o.count}</strong>
                    </span>
                  ))}
                  {b.unanswered > 0 && (
                    <span className="text-xs text-gray-400">未作答 {b.unanswered}</span>
                  )}
                </div>
              </div>
            ))}
          </div>
        </details>
      )}

      {/* By zone */}
      {zoneEntries.length > 0 && (
        <div className="bg-white border border-gray-200 rounded-xl p-4">
          <h3 className="text-sm font-semibold text-gray-800 mb-1">按片区</h3>
          <p className="text-xs text-gray-400 mb-3">
            {anonymous
              ? '片区来自作答中的「您所在的片区是」；分母需导入名单后才可计算。'
              : '片区优先取名单里的「片区」字段，没有则用「部门」；完成率 = 已完成人数 / 该片区总人数。'}
          </p>
          <div className="space-y-3">
            {zoneEntries.map(([zone, d]) => {
              const ratio = anonymous
                ? (totalSubmitted > 0 ? d.submitted / totalSubmitted : 0)
                : (d.total > 0 ? d.completed / d.total : 0);
              return (
                <div key={zone}>
                  <div className="flex items-center justify-between mb-1 gap-3">
                    <span className="text-sm text-gray-700 truncate">{zone}</span>
                    <span className="text-xs text-gray-500 flex-shrink-0">
                      {anonymous
                        ? `已作答 ${d.submitted} · 占 ${(ratio * 100).toFixed(1)}%`
                        : `已完成 ${d.completed}/${d.total} · ${(ratio * 100).toFixed(1)}%`}
                    </span>
                  </div>
                  <div className="h-2 bg-gray-100 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-green-500 rounded-full"
                      style={{ width: `${Math.min(ratio * 100, 100)}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Recent completions */}
      {!anonymous && recentCompletions.length > 0 && (
        <div className="bg-white border border-gray-200 rounded-xl p-4">
          <h3 className="text-sm font-semibold text-gray-800 mb-3">最近完成</h3>
          <div className="space-y-2">
            {recentCompletions.map(p => (
              <div key={p._key} className="flex items-center justify-between py-1">
                <span className="text-sm text-gray-700">{p.properties.name}</span>
                <span className="text-xs text-gray-400">{formatServerTime(p.properties.completed_at)}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}


function ResultsView({
  responses, surveyTemplate, onViewResponse, onViewReport,
}: {
  responses: SurveyResponse[];
  surveyTemplate: string;
  onViewResponse: (key: string) => void;
  onViewReport: (key: string) => void;
}) {
  const submitted = responses.filter(r => r.properties.status === 'submitted');

  if (submitted.length === 0) {
    return (
      <div className="bg-white border border-gray-200 rounded-xl p-8 text-center">
        <p className="text-sm text-gray-400">暂无已提交的作答</p>
      </div>
    );
  }

  return (
    <div className="bg-white border border-gray-200 rounded-xl overflow-hidden">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-gray-100 bg-gray-50">
            <th className="text-left px-4 py-2 text-gray-500 font-medium">姓名</th>
            <th className="text-left px-4 py-2 text-gray-500 font-medium">提交时间</th>
            <th className="text-left px-4 py-2 text-gray-500 font-medium">有效性</th>
            <th className="text-right px-4 py-2 text-gray-500 font-medium">操作</th>
          </tr>
        </thead>
        <tbody>
          {submitted.map(r => {
            const p = r.properties;
            const isValid = p.consistency?.is_valid !== false;
            // 按作答自身的模板分流：问卷模板被改过之后，历史 OPI 作答不能被
            // 送进通用详情，自定义作答也不能被送进 OPI 报告。
            const isOpi = (p.template || surveyTemplate) === 'opi';
            return (
              <tr key={r._key} className="border-b border-gray-50 hover:bg-gray-50">
                <td className="px-4 py-2 text-gray-800">{p.participant_name}</td>
                <td className="px-4 py-2 text-gray-500">
                  <span title={p.submitted_at ? undefined : '旧数据无提交时间，显示开始作答时间'}>
                    {formatServerTime(p.submitted_at || p.started_at)}
                  </span>
                </td>
                <td className="px-4 py-2">
                  <span className={`text-xs px-2 py-0.5 rounded-full ${isValid ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'}`}>
                    {isValid ? '有效' : '无效'}
                  </span>
                </td>
                <td className="px-4 py-2 text-right">
                  <button
                    onClick={() => (isOpi ? onViewReport(r._key) : onViewResponse(r._key))}
                    className="text-xs text-blue-600 hover:text-blue-800"
                  >
                    {isOpi ? '查看报告' : '查看作答'}
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
