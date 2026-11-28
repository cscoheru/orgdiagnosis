'use client';

import { useState, useEffect } from 'react';
import { REPORT_TYPE_OPTIONS, type ReportType } from '@/lib/api/opi-report-mappings';
import { listOPIProfiles, listSurveys, listSurveyResponses } from '@/lib/api/assessment-api';
import type { OPIProfile, Survey, SurveyResponse } from '@/types/assessment';
import ProfileReport from './reports/ProfileReport';
import CompetencyReport from './reports/CompetencyReport';

interface Props {
  projectId: string;
  lastAnalysis: any | null;
  overrideEmployeeName?: string;
}

export default function OPIReportViewer({ projectId, lastAnalysis, overrideEmployeeName }: Props) {
  const [selectedReports, setSelectedReports] = useState<ReportType[]>(['profile']);
  const [profiles, setProfiles] = useState<OPIProfile[]>([]);
  const [surveyResponses, setSurveyResponses] = useState<SurveyResponse[]>([]);
  const [selectedProfileKey, setSelectedProfileKey] = useState<string | null>(null);
  const [selectedResponseKey, setSelectedResponseKey] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    setLoading(true);
    Promise.all([
      listOPIProfiles(projectId).catch(() => ({ items: [] })),
      listSurveys(projectId).catch(() => ({ items: [] })),
    ]).then(([profileData, surveyData]) => {
      setProfiles(profileData.items || []);
      const surveys = surveyData.items || [];

      // Load all responses from all surveys
      if (surveys.length > 0) {
        Promise.all(
          surveys.map((s: Survey) => listSurveyResponses(s._key).catch(() => ({ items: [] })))
        ).then(responseResults => {
          const allResponses = responseResults.flatMap(r => (r.items || []) as SurveyResponse[]);
          setSurveyResponses(allResponses);
          setLoading(false);
        });
      } else {
        setLoading(false);
      }
    });
  }, [projectId]);

  const toggleReport = (rt: ReportType) => {
    if (rt === 'profile') return;
    setSelectedReports(prev =>
      prev.includes(rt) ? prev.filter(r => r !== rt) : [...prev, rt]
    );
  };

  // Determine the active data source
  let convertedScores: Record<string, number> | null = null;
  let employeeName = '';

  // Priority 1: lastAnalysis passed from parent (e.g. from survey results)
  if (lastAnalysis?.converted_scores) {
    convertedScores = lastAnalysis.converted_scores;
    employeeName = overrideEmployeeName || '';
  }

  // Priority 2: explicitly selected survey response
  if (!convertedScores && selectedResponseKey) {
    const resp = surveyResponses.find(r => r._key === selectedResponseKey);
    if (resp?.properties?.converted_scores) {
      convertedScores = resp.properties.converted_scores;
      employeeName = resp.properties.participant_name || '';
    }
  }

  // Priority 3: explicitly selected OPI profile
  if (!convertedScores && selectedProfileKey) {
    const prof = profiles.find(p => p._key === selectedProfileKey);
    const props = prof?.properties;
    if (props) {
      convertedScores = props.converted_scores || props.normalized_scores || null;
      employeeName = props.employee_name || '';
    }
  }

  // Priority 4: auto-select first available source
  if (!convertedScores) {
    if (surveyResponses.length > 0) {
      const first = surveyResponses[0];
      if (first.properties.converted_scores) {
        convertedScores = first.properties.converted_scores;
        employeeName = first.properties.participant_name || '';
      }
    } else if (profiles.length > 0) {
      const first = profiles[0];
      const props = first.properties;
      convertedScores = props.converted_scores || props.normalized_scores || null;
      employeeName = props.employee_name || '';
    }
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center h-32">
        <div className="w-5 h-5 border-2 border-blue-600 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  const hasAnyData = lastAnalysis || profiles.length > 0 || surveyResponses.length > 0;

  if (!hasAnyData) {
    return (
      <div className="bg-white border border-gray-200 rounded-xl p-8 text-center">
        <p className="text-gray-500 text-sm">请先完成测评，才能查看报告</p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Report type selector */}
      <div className="bg-white border border-gray-200 rounded-xl p-4">
        <h3 className="text-sm font-semibold text-gray-800 mb-3">选择报告类型</h3>
        <div className="flex flex-wrap gap-2">
          {REPORT_TYPE_OPTIONS.map(opt => (
            <label
              key={opt.id}
              className={`flex items-center gap-2 px-3 py-2 rounded-lg border text-sm cursor-pointer transition-colors ${
                selectedReports.includes(opt.id)
                  ? 'border-indigo-300 bg-indigo-50 text-indigo-700'
                  : 'border-gray-200 text-gray-600 hover:border-gray-300'
              }`}
            >
              <input
                type="checkbox"
                checked={selectedReports.includes(opt.id)}
                onChange={() => toggleReport(opt.id)}
                disabled={opt.required}
                className="accent-indigo-600"
              />
              <span className="font-medium">{opt.name}</span>
              {opt.required && <span className="text-xs text-indigo-400">(必选)</span>}
            </label>
          ))}
        </div>
      </div>

      {/* Profile/Response selector */}
      {(profiles.length > 0 || surveyResponses.length > 0) && !lastAnalysis && (
        <div className="bg-white border border-gray-200 rounded-xl p-4">
          <h3 className="text-sm font-semibold text-gray-800 mb-2">测评档案</h3>
          <div className="flex flex-wrap gap-2">
            {surveyResponses
              .filter(r => r.properties.status === 'submitted' && r.properties.converted_scores)
              .map(r => (
                <button
                  key={r._key}
                  onClick={() => { setSelectedResponseKey(r._key); setSelectedProfileKey(null); }}
                  className={`px-3 py-1.5 text-sm rounded-lg border ${
                    selectedResponseKey === r._key ? 'border-indigo-300 bg-indigo-50 text-indigo-700' : 'border-gray-200 text-gray-600'
                  }`}
                >
                  {r.properties.participant_name || r._key}
                  {!r.properties.consistency?.is_valid && (
                    <span className="text-xs text-amber-500 ml-1">(无效)</span>
                  )}
                </button>
              ))
            }
            {profiles.map(p => (
              <button
                key={p._key}
                onClick={() => { setSelectedProfileKey(p._key); setSelectedResponseKey(null); }}
                className={`px-3 py-1.5 text-sm rounded-lg border ${
                  selectedProfileKey === p._key ? 'border-indigo-300 bg-indigo-50 text-indigo-700' : 'border-gray-200 text-gray-600'
                }`}
              >
                {p.properties.employee_name || p._key}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Report content */}
      {!convertedScores ? (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 text-sm text-amber-700">
          所选档案没有转化分数数据。请通过问卷重新提交。
        </div>
      ) : (
        <div className="space-y-8">
          {selectedReports.includes('profile') && (
            <ProfileReport convertedScores={convertedScores} employeeName={employeeName} />
          )}
          {selectedReports.includes('universal') && (
            <CompetencyReport convertedScores={convertedScores} reportType="universal" />
          )}
          {selectedReports.includes('sales') && (
            <CompetencyReport convertedScores={convertedScores} reportType="sales" />
          )}
          {selectedReports.includes('leadership') && (
            <CompetencyReport convertedScores={convertedScores} reportType="leadership" />
          )}
        </div>
      )}
    </div>
  );
}
