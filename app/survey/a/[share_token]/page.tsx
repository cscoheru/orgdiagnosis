'use client';

import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import SurveyFillForm from '@/components/assessment/survey/SurveyFillForm';
import { getAnonymousSurvey, submitAnonymousSurvey } from '@/lib/api/survey-tools-api';
import type { GenericPublicSurvey, SurveyAnswers } from '@/types/survey';

export default function AnonymousSurveyPage() {
  const params = useParams();
  const shareToken = params.share_token as string;

  const [data, setData] = useState<GenericPublicSurvey | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);

  useEffect(() => {
    (async () => {
      try {
        setData(await getAnonymousSurvey(shareToken));
      } catch (e) {
        setError(e instanceof Error ? e.message : '加载失败');
      } finally {
        setLoading(false);
      }
    })();
  }, [shareToken]);

  if (loading) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center">
        <div className="w-6 h-6 border-2 border-gray-800 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center px-4">
        <div className="bg-white rounded-2xl shadow-sm p-8 max-w-md text-center">
          <p className="text-sm text-red-600">{error || '问卷不存在'}</p>
          <p className="text-xs text-gray-400 mt-2">请向项目组索取新的链接</p>
        </div>
      </div>
    );
  }

  if (submitted) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center px-4">
        <div className="bg-white rounded-2xl shadow-sm p-8 max-w-md text-center">
          <div className="text-4xl mb-4">&#10003;</div>
          <h2 className="text-xl font-bold text-gray-900 mb-2">提交成功</h2>
          <p className="text-sm text-gray-500">感谢您的配合，可以关闭此页面。</p>
        </div>
      </div>
    );
  }

  return (
    <SurveyFillForm
      title={data.survey.title}
      description={data.survey.description}
      deadline={data.survey.deadline}
      numbering={data.survey.numbering}
      sections={data.sections}
      questions={data.questions}
      identityFields={data.collect_identity}
      draftKey={`survey_draft_anon_${shareToken}`}
      // 匿名链接常被转发到共用设备：用 sessionStorage，换人/换标签页即失效，
      // 避免后一个填答人看到前一个人的答案与身份。
      draftStorage="session"
      onSubmit={async (answers: SurveyAnswers, identity) => {
        await submitAnonymousSurvey(shareToken, answers, identity);
        setSubmitted(true);
      }}
    />
  );
}
