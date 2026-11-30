'use client';

import { useParams } from 'next/navigation';
import ThreeFAssessment from '@/components/assessment/ThreeFAssessment';

export default function ThreeFAssessmentPage() {
  const params = useParams();
  const projectId = params.id as string;

  return <ThreeFAssessment projectId={projectId} />;
}
