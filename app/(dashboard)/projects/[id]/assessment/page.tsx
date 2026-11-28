'use client';

import { useParams } from 'next/navigation';
import AssessmentOverview from '@/components/assessment/AssessmentOverview';

export default function AssessmentPage() {
  const params = useParams();
  const projectId = params.id as string;

  return <AssessmentOverview projectId={projectId} />;
}
