'use client';

import { useParams } from 'next/navigation';
import { useState } from 'react';
import SurveyDetailPage from '@/components/assessment/SurveyDetailPage';

export default function SurveyDetailRoute() {
  const params = useParams();
  const surveyId = params.surveyId as string;
  const projectId = params.id as string;

  return (
    <SurveyDetailPage
      surveyId={surveyId}
      projectId={projectId}
      onBack={() => window.history.back()}
      onViewReport={() => {}}
    />
  );
}
