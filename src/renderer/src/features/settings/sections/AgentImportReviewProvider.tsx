import { createContext, useContext, type ComponentType, type ReactNode } from 'react';
import type { CoreAgent, OutputOf } from '@/services';

export type Review = OutputOf<'agents.importStage'>['value'];
export interface ReviewProps {
  review: Review;
  onClose: () => void;
  onImported: (agent: CoreAgent) => void;
}
const ReviewContext = createContext<ComponentType<ReviewProps> | undefined>(undefined);
export function AgentImportReviewProvider({
  Review,
  children,
}: {
  Review: ComponentType<ReviewProps>;
  children: ReactNode;
}) {
  return <ReviewContext.Provider value={Review}>{children}</ReviewContext.Provider>;
}
export function useAgentReview() {
  return useContext(ReviewContext);
}
