// ReviewItem.tsx - Single AI review candidate row

import { useCallback } from 'preact/hooks';
import type { ReviewCandidate } from '../../shared/types';

interface ReviewItemProps {
  candidate: ReviewCandidate;
  isSelected: boolean;
  onToggle: (chatId: string) => void;
}

const REASON_CONFIG: Record<
  string,
  { label: string; className: string }
> = {
  inactive: { label: 'Inactive', className: 'dso-review-reason-badge--inactive' },
  very_short: { label: 'Very Short', className: 'dso-review-reason-badge--very_short' },
  greeting_only: { label: 'Greeting', className: 'dso-review-reason-badge--greeting_only' },
  abandoned: { label: 'Abandoned', className: 'dso-review-reason-badge--abandoned' },
  duplicate: { label: 'Duplicate', className: 'dso-review-reason-badge--duplicate' },
  low_value: { label: 'Low Value', className: 'dso-review-reason-badge--low_value' },
};

export function ReviewItem({ candidate, isSelected, onToggle }: ReviewItemProps) {
  const handleToggle = useCallback(() => {
    onToggle(candidate.chatId);
  }, [candidate.chatId, onToggle]);

  const reasonConfig = REASON_CONFIG[candidate.reason] || {
    label: candidate.reason,
    className: 'dso-review-reason-badge--low_value',
  };

  // Confidence level for bar coloring
  const confidencePercent = Math.round((candidate.confidence / 10) * 100);
  const confidenceLevel =
    candidate.confidence <= 3
      ? 'low'
      : candidate.confidence <= 6
        ? 'medium'
        : 'high';

  const badgeLabel = reasonConfig.label;
  const badgeClass = reasonConfig.className;

  return (
    <div
      className={`dso-review-candidate ${isSelected ? 'dso-review-candidate--selected' : ''}`}
      role="option"
      aria-selected={isSelected}
    >
      <div className="dso-review-candidate-header">
        <input
          type="checkbox"
          className="dso-review-checkbox"
          checked={isSelected}
          onChange={handleToggle}
          aria-label={`Select "${candidate.title}" for deletion review`}
        />
        <span className="dso-review-title" title={candidate.title}>
          {candidate.title || 'Untitled Chat'}
        </span>
        <span className={`dso-review-reason-badge ${badgeClass}`}>
          {badgeLabel}
        </span>
      </div>

      {/* Confidence bar */}
      <div className="dso-review-confidence">
        <div className="dso-review-confidence-bar" role="progressbar" aria-valuenow={candidate.confidence} aria-valuemin={0} aria-valuemax={10}>
          <div
            className={`dso-review-confidence-fill dso-review-confidence-fill--${confidenceLevel}`}
            style={{ width: `${confidencePercent}%` }}
          />
        </div>
        <span className="dso-review-confidence-label">
          {candidate.confidence}/10
        </span>
      </div>

      {/* Explanation */}
      {candidate.explanation && (
        <div className="dso-review-explanation">
          {candidate.explanation}
        </div>
      )}
    </div>
  );
}
